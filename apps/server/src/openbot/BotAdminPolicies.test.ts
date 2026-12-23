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
  type CreditsHoldResolution,
} from "./BotAdminPolicies.ts";
import type {
  OpenBotMediaApprovalChoice,
  OpenBotMediaApprovalOffer,
} from "../../../../packages/contracts/src/openbotAdminPolicies.ts";

const testLayer = Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto);

const SAMPLE_MEDIA_OFFER: OpenBotMediaApprovalOffer = {
  kind: "image",
  prompt: "A sunny alpine lake at dawn",
  agentModel: "gpt-image-2.6",
  choice: {
    model: "gpt-image-2.6",
    aspect: "16:9",
    resolution: "1024",
    duration: null,
    audio: false,
  },
  defaultModel: null,
  canSetDefault: true,
  models: [
    {
      id: "gpt-image-2.6",
      kind: "image",
      name: "GPT Image 2.6",
      maker: "OpenAI",
      variant: null,
      aspects: ["1:1", "16:9"],
      defaultAspect: "1:1",
      resolutions: ["1024", "2048"],
      defaultResolution: "1024",
      durations: [],
      defaultDuration: null,
      frames: 0,
      references: 4,
      audio: false,
      maxCount: 4,
      promptRequired: true,
      prices: [{ resolution: "1024", unit: "item", credits: 12, silentCredits: null }],
    },
    {
      id: "flux-pro",
      kind: "image",
      name: "Flux Pro",
      maker: "BFL",
      variant: null,
      aspects: ["1:1", "16:9"],
      defaultAspect: "16:9",
      resolutions: ["1024"],
      defaultResolution: "1024",
      durations: [],
      defaultDuration: null,
      frames: 0,
      references: 2,
      audio: false,
      maxCount: 2,
      promptRequired: true,
      prices: [{ resolution: "1024", unit: "item", credits: 8, silentCredits: null }],
    },
  ],
  balance: { available: 100, welcome: 20 },
};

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

  it.effect(
    "manages plan-card, browser-computer-sharing, and agent-defaults with set-agent-default-choice and persistence",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-admin-defaults-" });
          let defaultsChangedCount = 0;

          const admin = yield* makeBotAdminPolicies({
            stateDir,
            listAgentIds: () => ["bot-a", "bot-b"],
            onAgentDefaultsChanged: () => {
              defaultsChangedCount += 1;
            },
          });

          // Defaults match OpenBot 1:1.
          expect(admin.planCardEnabled("bot-a")).toBe(false);
          expect(admin.planStartAfterMs()).toBe(10_000);
          expect(admin.agentAutomationAllowed("bot-a")).toBe(false);
          expect(admin.agentNewChatAllowed("bot-a")).toBe(true);
          expect(admin.effectiveBusyMessageMode("bot-a")).toBe("steer");
          expect(admin.effectiveAutomationRunsPerHour()).toBe(30);
          expect(admin.effectiveCommitCoAuthor()).toBe(true);
          expect(admin.browserComputerSharing()).toEqual({ sharing: false });

          // Plan card get & update per agent.
          const planInitial = yield* admin.action({ _tag: "getPlanCard", agentId: "bot-a" });
          expect(planInitial).toEqual({
            _tag: "planCard",
            agentId: "bot-a",
            quickAcknowledgement: false,
          });
          const planEnabled = yield* admin.action({
            _tag: "updatePlanCard",
            agentId: "bot-a",
            quickAcknowledgement: true,
            actor: "alice",
          });
          expect(planEnabled).toEqual({
            _tag: "planCard",
            agentId: "bot-a",
            quickAcknowledgement: true,
          });
          expect(admin.planCardEnabled("bot-a")).toBe(true);
          expect(admin.planCardEnabled("bot-b")).toBe(false);

          // Browser computer sharing (host-level and per-server).
          const shareHost = yield* admin.action({
            _tag: "setBrowserComputerSharing",
            sharing: true,
            actor: "alice",
          });
          expect(shareHost).toEqual({
            _tag: "browserComputerSharing",
            sharing: true,
            serverId: null,
          });
          const sharePeer = yield* admin.action({
            _tag: "setBrowserComputerSharing",
            sharing: false,
            serverId: "remote-1",
            actor: "alice",
          });
          expect(sharePeer).toEqual({
            _tag: "browserComputerSharing",
            sharing: false,
            serverId: "remote-1",
          });
          expect(admin.browserComputerSharing()).toEqual({ sharing: true });
          expect(admin.browserComputerSharing("remote-1")).toEqual({ sharing: false });
          expect(admin.browserComputerSharing("remote-2")).toEqual({ sharing: true });

          // Invalid agent-defaults bounds are refused.
          const badPlanMs = yield* admin
            .action({
              _tag: "updateAgentDefaults",
              patch: { planStartAfterMs: 4_000 },
            })
            .pipe(Effect.flip);
          expect(badPlanMs.reason).toBe("refused");

          const badPlanStep = yield* admin
            .action({
              _tag: "updateAgentDefaults",
              patch: { planStartAfterMs: 5_500 },
            })
            .pipe(Effect.flip);
          expect(badPlanStep.reason).toBe("refused");

          const badRuns = yield* admin
            .action({
              _tag: "updateAgentDefaults",
              patch: { automationRunsPerHour: 0 },
            })
            .pipe(Effect.flip);
          expect(badRuns.reason).toBe("refused");

          // Update host defaults and busyMessageMode.
          const updatedDefaults = yield* admin.action({
            _tag: "updateAgentDefaults",
            actor: "alice",
            patch: {
              allowAutomation: true,
              allowNewChat: false,
              quickAcknowledgement: true,
              planStartAfterMs: null,
              automationRunsPerHour: 120,
              commitCoAuthor: false,
              busyMessageMode: "queue",
            },
          });
          expect(defaultsChangedCount).toBe(1);
          expect(updatedDefaults._tag).toBe("agentDefaults");
          if (updatedDefaults._tag === "agentDefaults") {
            expect(updatedDefaults.overview.busyMessageMode).toBe("queue");
            expect(updatedDefaults.overview.defaults).toEqual({
              allowAutomation: true,
              allowNewChat: false,
              quickAcknowledgement: true,
              planStartAfterMs: null,
              automationRunsPerHour: 120,
              commitCoAuthor: false,
            });
            expect(updatedDefaults.overview.agents).toEqual([
              {
                agentId: "bot-a",
                allowAutomation: null,
                allowNewChat: null,
                quickAcknowledgement: true,
                busyMessageMode: null,
              },
              {
                agentId: "bot-b",
                allowAutomation: null,
                allowNewChat: null,
                quickAcknowledgement: null,
                busyMessageMode: null,
              },
            ]);
          }
          expect(admin.planCardEnabled("bot-b")).toBe(true);
          expect(admin.planStartAfterMs()).toBeNull();
          expect(admin.effectiveBusyMessageMode("bot-b")).toBe("queue");

          // setAgentDefaultChoice sets explicit overrides and resets to "default" (null).
          yield* admin.action({
            _tag: "setAgentDefaultChoice",
            agentIds: ["bot-a", "bot-b"],
            setting: "busyMessageMode",
            choice: "on",
            actor: "alice",
          });
          expect(admin.effectiveBusyMessageMode("bot-a")).toBe("steer");
          expect(admin.effectiveBusyMessageMode("bot-b")).toBe("steer");

          yield* admin.action({
            _tag: "setAgentDefaultChoice",
            agentIds: ["bot-b"],
            setting: "busyMessageMode",
            choice: "default",
            actor: "alice",
          });
          expect(admin.effectiveBusyMessageMode("bot-b")).toBe("queue");

          yield* admin.action({
            _tag: "setAgentDefaultChoice",
            agentIds: ["bot-a"],
            setting: "quickAcknowledgement",
            choice: "off",
            actor: "alice",
          });
          expect(admin.planCardEnabled("bot-a")).toBe(false);

          // Reload verifies full persistence.
          const reloaded = yield* makeBotAdminPolicies({
            stateDir,
            listAgentIds: () => ["bot-a", "bot-b"],
          });
          expect(reloaded.planCardEnabled("bot-a")).toBe(false);
          expect(reloaded.planCardEnabled("bot-b")).toBe(true);
          expect(reloaded.planStartAfterMs()).toBeNull();
          expect(reloaded.effectiveAutomationRunsPerHour()).toBe(120);
          expect(reloaded.effectiveCommitCoAuthor()).toBe(false);
          expect(reloaded.effectiveBusyMessageMode("bot-a")).toBe("steer");
          expect(reloaded.effectiveBusyMessageMode("bot-b")).toBe("queue");
          expect(reloaded.browserComputerSharing()).toEqual({ sharing: true });
          expect(reloaded.browserComputerSharing("remote-1")).toEqual({ sharing: false });
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect(
    "manages claude-compact-window and context-compaction-sizes with 1:1 OpenBot coupling",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-admin-compaction-" });
          let compactionChanges = 0;

          const admin = yield* makeBotAdminPolicies({
            stateDir,
            onCompactionSizeChanged: () => {
              compactionChanges += 1;
            },
          });

          // Defaults: 200_000 for Claude and all 7 OpenBot compaction providers.
          expect(admin.claudeCompactWindow()).toBe(200_000);
          expect(admin.compactionSize("claude")).toBe(200_000);
          expect(admin.openBotContextCompactionSize("claude")).toBeNull();
          expect(admin.compactionSize("codex")).toBe(200_000);
          expect(admin.openBotContextCompactionSize("codex")).toBe(200_000);
          expect(admin.compactionSize("unknown")).toBeNull();
          expect(admin.transferredContextCompactionSizes()).toEqual([]);

          // Out-of-range values are refused.
          const tooSmall = yield* admin
            .action({ _tag: "setClaudeCompactWindow", tokens: 50_000 })
            .pipe(Effect.flip);
          expect(tooSmall.reason).toBe("refused");

          const tooLarge = yield* admin
            .action({ _tag: "setContextCompactionSize", provider: "codex", tokens: 1_500_000 })
            .pipe(Effect.flip);
          expect(tooLarge.reason).toBe("refused");

          // Updating via contextCompactionSizes for "claude" delegates to claudeCompactWindow.
          const claudeUpdated = yield* admin.action({
            _tag: "setContextCompactionSize",
            provider: "claude",
            tokens: 400_000,
            actor: "alice",
          });
          expect(claudeUpdated._tag).toBe("contextCompactionSizes");
          expect(admin.claudeCompactWindow()).toBe(400_000);
          expect(compactionChanges).toBe(1);

          // Updating a non-Claude provider stores null (disabled) or token count independently.
          yield* admin.action({
            _tag: "setContextCompactionSize",
            provider: "codex",
            tokens: null,
            actor: "alice",
          });
          yield* admin.action({
            _tag: "setContextCompactionSize",
            provider: "opencode",
            tokens: 300_000,
            actor: "alice",
          });
          expect(compactionChanges).toBe(3);

          expect(admin.compactionSize("codex")).toBeNull();
          expect(admin.openBotContextCompactionSize("codex")).toBeNull();
          expect(admin.compactionSize("opencode")).toBe(300_000);
          expect(admin.compactionSize("pi")).toBe(200_000);
          expect(admin.transferredContextCompactionSizes()).toEqual([
            { provider: "codex", tokens: null },
            { provider: "opencode", tokens: 300_000 },
            { provider: "claude", tokens: 400_000 },
          ]);

          // Reload confirms persistence.
          const reloaded = yield* makeBotAdminPolicies({ stateDir });
          const windowResult = yield* reloaded.action({ _tag: "getClaudeCompactWindow" });
          expect(windowResult).toEqual({ _tag: "claudeCompactWindow", tokens: 400_000 });
          const sizesResult = yield* reloaded.action({ _tag: "getContextCompactionSizes" });
          expect(sizesResult._tag).toBe("contextCompactionSizes");
          if (sizesResult._tag === "contextCompactionSizes") {
            expect(sizesResult.sizes.find((s) => s.provider === "claude")?.tokens).toBe(400_000);
            expect(sizesResult.sizes.find((s) => s.provider === "codex")?.tokens).toBeNull();
            expect(sizesResult.sizes.find((s) => s.provider === "opencode")?.tokens).toBe(300_000);
            expect(sizesResult.sizes.find((s) => s.provider === "pi")?.tokens).toBe(200_000);
          }
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect(
    "manages credits-ask-muted, media-approval read/respond, and grouped credits-hold resolution",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-admin-credits-" });

          const admin = yield* makeBotAdminPolicies({ stateDir });

          // Credits ask muted: admin toggles askWhenBlocked; non-admin toggles per-member list.
          expect(yield* admin.action({ _tag: "readCreditsAskMuted" })).toEqual({
            _tag: "creditsAskMuted",
            muted: false,
          });
          expect(
            yield* admin.action({
              _tag: "setCreditsAskMuted",
              muted: true,
              memberId: "member-1",
              canAdminister: false,
              actor: "bob",
            }),
          ).toEqual({ _tag: "creditsAskMuted", muted: true });
          expect(admin.creditsAskMuted({ id: "member-1", canAdminister: false })).toBe(true);
          expect(admin.creditsAskMuted({ id: "member-2", canAdminister: false })).toBe(false);
          expect(admin.creditsAskMuted({ id: "owner-1", canAdminister: true })).toBe(false);
          expect(admin.creditsAsksMutedForAll(["member-1"])).toBe(true);
          expect(admin.creditsAsksMutedForAll(["member-1", "member-2"])).toBe(false);

          yield* admin.action({
            _tag: "setCreditsAskMuted",
            muted: true,
            actor: "alice",
          });
          expect(admin.mediaApprovalCredits().askWhenBlocked).toBe(false);
          expect(admin.creditsAskMuted(null)).toBe(true);

          // Media approval read & respond.
          let resolvedChoice: OpenBotMediaApprovalChoice | null = null;
          admin.registerPendingMediaApproval({
            agentId: "bot-1",
            requestId: "req-media-1",
            offer: SAMPLE_MEDIA_OFFER,
            onRespond: (choice) => {
              resolvedChoice = choice;
            },
          });

          const readNonAdmin = yield* admin.action({
            _tag: "readMediaApproval",
            agentId: "bot-1",
            requestId: "req-media-1",
            canAdminister: false,
            owner: false,
          });
          expect(readNonAdmin._tag).toBe("mediaApproval");
          if (readNonAdmin._tag === "mediaApproval") {
            expect(readNonAdmin.media?.canSetDefault).toBe(false);
            expect(readNonAdmin.media?.agentModel).toBe("gpt-image-2.6");
            expect(readNonAdmin.hold).toBeNull();
          }

          // Unknown model in choice is refused.
          const badChoice = yield* admin
            .action({
              _tag: "respondToMediaApproval",
              agentId: "bot-1",
              requestId: "req-media-1",
              choice: {
                model: "not-in-offer",
                aspect: "1:1",
                resolution: "1024",
                duration: null,
                audio: false,
              },
            })
            .pipe(Effect.flip);
          expect(badChoice.reason).toBe("refused");

          const chosen: OpenBotMediaApprovalChoice = {
            model: "flux-pro",
            aspect: "16:9",
            resolution: "1024",
            duration: null,
            audio: false,
          };
          const responded = yield* admin.action({
            _tag: "respondToMediaApproval",
            agentId: "bot-1",
            requestId: "req-media-1",
            choice: chosen,
            actor: "alice",
          });
          expect(responded).toEqual({
            _tag: "mediaApprovalResponded",
            agentId: "bot-1",
            requestId: "req-media-1",
            choice: chosen,
          });
          expect(resolvedChoice).toEqual(chosen);
          expect(admin.pendingMediaApproval("bot-1", "req-media-1")).toBeNull();

          // Grouped credits holds: agents off -> non-admin refused enable -> admin enables -> insufficient balance -> recheck resolves when funded.
          yield* admin.updateMediaApprovalCredits({ agents: false, askWhenBlocked: true });
          let serverBalance: number | null = 10;
          const resolutions: CreditsHoldResolution[] = [];

          admin.registerPendingCreditsHold({
            agentId: "bot-1",
            requestId: "hold-1",
            threadId: "thread-1",
            turnId: "turn-1",
            call: { kind: "image", cost: 12 },
            balance: 10,
            own: 50,
            wallet: {
              balance: () => Effect.succeed(serverBalance),
              own: () => Effect.succeed(50),
            },
            onResolve: (r) => resolutions.push(r),
          });
          admin.registerPendingCreditsHold({
            agentId: "bot-1",
            requestId: "hold-2",
            threadId: "thread-1",
            turnId: "turn-1",
            call: { kind: "video", cost: 18 },
            balance: 10,
            own: 50,
            wallet: {
              balance: () => Effect.succeed(serverBalance),
              own: () => Effect.succeed(50),
            },
            onResolve: (r) => resolutions.push(r),
          });

          const holdRead = yield* admin.action({
            _tag: "readMediaApproval",
            agentId: "bot-1",
            requestId: "hold-1",
            canAdminister: true,
            owner: true,
          });
          expect(holdRead._tag).toBe("mediaApproval");
          if (holdRead._tag === "mediaApproval") {
            expect(holdRead.hold).toEqual({
              reason: "agentsOff",
              images: 1,
              videos: 1,
              cost: 30,
              balance: 10,
              canEnable: true,
            });
          }

          // Non-admin cannot enable agents.
          const nonAdminEnable = yield* admin
            .action({
              _tag: "respondToCreditsHold",
              agentId: "bot-1",
              requestId: "hold-1",
              action: "enable",
              memberId: "member-1",
              canAdminister: false,
              owner: false,
            })
            .pipe(Effect.flip);
          expect(nonAdminEnable.reason).toBe("refused");

          // Non-owner cannot use personal ("own") credits.
          const nonOwnerOwn = yield* admin
            .action({
              _tag: "respondToCreditsHold",
              agentId: "bot-1",
              requestId: "hold-1",
              action: "own",
              memberId: "admin-1",
              canAdminister: true,
              owner: false,
            })
            .pipe(Effect.flip);
          expect(nonOwnerOwn.reason).toBe("refused");

          // Admin enables agents, but balance (10) < total cost (30) -> returns updated "balance" hold with own=50.
          const afterEnable = yield* admin.action({
            _tag: "respondToCreditsHold",
            agentId: "bot-1",
            requestId: "hold-1",
            action: "enable",
            canAdminister: true,
            owner: true,
            actor: "alice",
          });
          expect(admin.mediaApprovalCredits().agents).toBe(true);
          expect(afterEnable).toEqual({
            _tag: "creditsHold",
            hold: {
              reason: "balance",
              images: 1,
              videos: 1,
              cost: 30,
              balance: 10,
              canEnable: true,
              own: 50,
            },
          });
          expect(resolutions).toHaveLength(0);

          // Topping up server balance and rechecking resolves both grouped holds automatically.
          serverBalance = 40;
          yield* admin.recheckCreditsHolds();
          expect(resolutions).toHaveLength(2);
          expect(resolutions[0]?.action).toBe("continue");
          expect(resolutions[0]?.automatic).toBe(true);
          expect(admin.pendingCreditsHold("bot-1", "hold-1")).toBeNull();
          expect(admin.pendingCreditsHold("bot-1", "hold-2")).toBeNull();

          // Mute action on a credits hold resolves the hold and mutes credit asks for that member.
          const muteResolutions: CreditsHoldResolution[] = [];
          admin.registerPendingCreditsHold({
            agentId: "bot-1",
            requestId: "hold-mute",
            threadId: "thread-2",
            turnId: "turn-2",
            call: { kind: "image", cost: 10 },
            balance: 0,
            own: null,
            onResolve: (r) => muteResolutions.push(r),
          });
          const muteResult = yield* admin.action({
            _tag: "respondToCreditsHold",
            agentId: "bot-1",
            requestId: "hold-mute",
            action: "mute",
            memberId: "member-2",
            canAdminister: false,
            owner: false,
            actor: "carol",
          });
          expect(muteResult).toEqual({ _tag: "creditsHold", hold: null });
          expect(muteResolutions).toHaveLength(1);
          expect(muteResolutions[0]?.action).toBe("mute");
          expect(admin.creditsAskMuted({ id: "member-2", canAdminister: false })).toBe(true);

          // Reload verifies persisted creditsAskMutedMembers & mediaApprovalCredits.
          const reloaded = yield* makeBotAdminPolicies({ stateDir });
          expect(reloaded.creditsAskMuted({ id: "member-1", canAdminister: false })).toBe(true);
          expect(reloaded.creditsAskMuted({ id: "member-2", canAdminister: false })).toBe(true);
          expect(reloaded.mediaApprovalCredits().agents).toBe(true);
          expect(reloaded.mediaApprovalCredits().askWhenBlocked).toBe(true);
        }).pipe(Effect.provide(testLayer)),
      ),
  );
});
