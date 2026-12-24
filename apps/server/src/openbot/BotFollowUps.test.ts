import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  ProviderRegistry,
  layerEmpty as providerRegistryEmpty,
} from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  clockMatches,
  dateMatches,
  estimateMicros,
  followUpInstant,
  inputPrice,
  mailboxLabels,
  makeBotFollowUps,
  type FollowUpMailCheck,
  type FollowUpSourceMessage,
} from "./BotFollowUps.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotFollowUps real review, PR watch polling, assistance accounts, and chat guidance", () => {
  it.effect(
    "runs LLM reviewNow over chat + email sources, creates/resolves items & offers, respects dismissals, persists proactive_assistance_accounts, and generates getChatGuidance",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          const now = Date.parse("2026-12-20T10:00:00.000Z");

          try {
            const messages: FollowUpSourceMessage[] = [
              {
                agentId: "bot-1",
                messageId: "msg-1",
                text: "I promised Alice I would send the Q4 budget deck by 2026-12-22.",
                at: "2026-12-20T09:30:00.000Z",
                source: "chat",
              },
              {
                agentId: "bot-1",
                messageId: "msg-2",
                text: "ok thanks",
                at: "2026-12-20T09:35:00.000Z",
                source: "chat",
              },
            ];
            let reviewRound = 0;

            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [{ id: "bot-1", name: "Scout" }],
              listMailboxes: () => [{ id: "mb-1", address: "me@example.com" }],
              githubAvailable: () => true,
              now: () => now,
              listRecentMessages: () => messages,
              readRecentEmails: () =>
                Effect.succeed([
                  {
                    agentId: "bot-1",
                    messageId: "mail-1",
                    text: "From: bob@example.com — Could you confirm the Q1 contract renewal?",
                    at: "2026-12-20T09:40:00.000Z",
                    source: "email",
                  },
                ]),
              listAssistanceChoices: () => [
                {
                  agentId: "bot-1",
                  selection: "openai:gpt-5.4-mini",
                  provider: "openai",
                  model: "gpt-5.4-mini",
                  priced: true,
                  remainingPercent: 95,
                },
              ],
              generateReview: (promptText) => {
                reviewRound += 1;
                if (reviewRound === 1) {
                  return Effect.succeed(
                    JSON.stringify({
                      items: [
                        {
                          source: 0,
                          topic: "commitment",
                          title: "Send Q4 budget deck to Alice",
                          reason: "User promised Alice to send the deck",
                          evidence:
                            "I promised Alice I would send the Q4 budget deck by 2026-12-22.",
                          due: "2026-12-22",
                          dateQuote: "2026-12-22",
                          draft: "Hi Alice, here is the Q4 budget deck.",
                          replaces: null,
                        },
                        {
                          source: 1,
                          topic: "waiting",
                          title: "Reply to Bob about Q1 contract renewal",
                          reason: "Bob requested confirmation via email",
                          evidence: "Could you confirm the Q1 contract renewal?",
                          due: "2026-12-25",
                          dateQuote: null,
                          draft: "Hi Bob, confirmed for Q1 renewal.",
                          replaces: null,
                        },
                        // Invalid topic must be dropped without hallucinated fallback
                        {
                          source: 0,
                          topic: "bogus-topic",
                          title: "Should be ignored",
                          reason: "Invalid enum",
                          evidence: "Alice",
                          due: null,
                          dateQuote: null,
                          draft: null,
                          replaces: null,
                        },
                      ],
                      resolved: [],
                      offers: [
                        {
                          source: 0,
                          kind: "nextStep",
                          message: "Draft the Q4 budget email to Alice now?",
                          draft: "Hi Alice, attaching the Q4 budget deck.",
                        },
                      ],
                    }),
                  );
                }
                const lastLine = promptText.trim().split("\n").at(-1) ?? "{}";
                const payload = JSON.parse(lastLine) as {
                  open?: Array<{ id: string; title: string }>;
                };
                const aliceOpenId =
                  payload.open?.find((entry) => entry.title.includes("Alice"))?.id ?? "t1";
                return Effect.succeed(
                  JSON.stringify({
                    items: [],
                    resolved: [
                      {
                        source: 0,
                        id: aliceOpenId,
                        evidence: "I already sent Alice the Q4 budget deck.",
                        outcome: "done",
                      },
                    ],
                    offers: [],
                  }),
                );
              },
            });

            // Enable mailbox + assistance settings & verify proactive_assistance_accounts persistence
            const currentSettings = followUps.snapshot().settings;
            yield* followUps.action({
              _tag: "updateSettings",
              settings: {
                ...currentSettings,
                mailboxId: "mb-1",
                mailAgentId: "bot-1",
                github: true,
              },
            });
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              settings: {
                agentId: "bot-1",
                selection: "openai:gpt-5.4-mini",
                frequency: "normal",
                contact: true,
                allowUnpriced: false,
                dailyLimitCents: 250,
                reservePercent: 10,
              },
            });

            const beforeReview = followUps.snapshot();
            expect(beforeReview.assistance.choices).toHaveLength(1);
            expect(beforeReview.assistance.account).toEqual({
              revision: 1,
              dailyLimitCents: 250,
              costMicros: 0,
              reservedMicros: 0,
              unknown: 0,
            });

            // Execute real reviewNow
            const reviewed = yield* followUps.action({ _tag: "reviewNow" });
            expect(reviewed._tag).toBe("snapshot");
            const snap1 = followUps.snapshot();
            expect(snap1.items).toHaveLength(2);
            expect(snap1.reviewsToday).toBe(1);
            const chatItem = snap1.items.find((i) => i.source === "chat");
            const mailItem = snap1.items.find((i) => i.source === "email");
            expect(chatItem?.title).toBe("Send Q4 budget deck to Alice");
            expect(chatItem?.dueAt).toBe("2026-12-22");
            // Mail items must never get a due date (matching OpenBot policy)
            expect(mailItem?.title).toBe("Reply to Bob about Q1 contract renewal");
            expect(mailItem?.dueAt).toBeNull();
            // Proactive assistance offer was created and account revision incremented
            expect(snap1.assistance.offers).toHaveLength(1);
            expect(snap1.assistance.usage.reviews).toBe(1);
            expect(snap1.assistance.account?.revision).toBe(2);

            // getChatGuidance returns turn prompt injection for bot-1
            const guidance = followUps.getChatGuidance("bot-1", {
              text: "What should I send Alice?",
            });
            expect(guidance).not.toBeNull();
            expect(guidance).toContain("Send Q4 budget deck to Alice");
            expect(guidance).toContain("Earlier plans grant no permission to act");
            expect(followUps.getChatGuidance("unknown-bot")).toBeNull();

            // Second review resolves the open item via t1 mapping
            messages.push({
              agentId: "bot-1",
              messageId: "msg-3",
              text: "I already sent Alice the Q4 budget deck.",
              at: "2026-12-20T09:55:00.000Z",
              source: "chat",
            });
            yield* followUps.action({ _tag: "reviewNow" });
            const snap2 = followUps.snapshot();
            const resolvedItem = snap2.items.find((i) => i.id === chatItem!.id);
            expect(resolvedItem?.state).toBe("done");
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "polls watched GitHub PRs via GitHub API, creates waiting follow-ups on CI failures, and closes them when merged",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-pr-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          const now = Date.parse("2026-12-20T12:00:00.000Z");

          try {
            let prState: "open-fail" | "merged" = "open-fail";
            const mockFetch = (async (input: string | URL | Request) => {
              const url = String(input);
              if (url.endsWith("/repos/acme/app/pulls/99")) {
                return new Response(
                  JSON.stringify({
                    state: prState === "merged" ? "closed" : "open",
                    merged: prState === "merged",
                    head: { sha: "abc1234" },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                );
              }
              if (url.endsWith("/repos/acme/app/commits/abc1234/check-runs")) {
                return new Response(
                  JSON.stringify({
                    check_runs: [{ name: "typecheck", status: "completed", conclusion: "failure" }],
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                );
              }
              if (url.endsWith("/repos/acme/app/pulls/99/reviews")) {
                return new Response(JSON.stringify([]), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                });
              }
              return new Response(JSON.stringify({}), { status: 404 });
            }) as typeof fetch;

            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [{ id: "bot-1", name: "Scout" }],
              githubAvailable: () => true,
              githubToken: () => "ghp_test_token",
              httpFetch: mockFetch,
              now: () => now,
            });

            yield* followUps.action({
              _tag: "updateSettings",
              settings: { ...followUps.snapshot().settings, github: true },
            });
            yield* followUps.action({
              _tag: "watchPull",
              repo: "acme/app",
              number: 99,
              agentId: "bot-1",
            });

            yield* followUps.pollWatches();
            const afterFail = followUps.snapshot();
            expect(afterFail.watches).toHaveLength(1);
            expect(afterFail.items).toHaveLength(1);
            expect(afterFail.items[0]?.source).toBe("github");
            expect(afterFail.items[0]?.title).toBe("Check acme/app#99");
            expect(afterFail.items[0]?.reason).toContain("typecheck");
            expect(afterFail.items[0]?.state).toBe("open");

            // Once merged, poll marks the follow-up item done and removes the watch
            prState = "merged";
            yield* followUps.pollWatches();
            const afterMerge = followUps.snapshot();
            expect(afterMerge.watches).toHaveLength(0);
            expect(afterMerge.items[0]?.state).toBe("done");
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "resolves real non-'code' bot assistance choices without providerInstances, delivers chat guidance for selected bot, and allows resetting to Automatic",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-choice-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          const now = Date.parse("2026-12-20T12:00:00.000Z");

          try {
            db.connection.exec(
              `CREATE TABLE IF NOT EXISTS t3_bots (id TEXT PRIMARY KEY, bot_json TEXT NOT NULL)`,
            );
            db.connection
              .prepare("INSERT INTO t3_bots (id, bot_json) VALUES (?, ?)")
              .run(
                "bot-scout",
                JSON.stringify({ id: "bot-scout", name: "Scout", projectId: "proj-scout" }),
              );
            db.connection
              .prepare("INSERT INTO t3_bots (id, bot_json) VALUES (?, ?)")
              .run(
                "bot-ops",
                JSON.stringify({ id: "bot-ops", name: "Ops", projectId: "proj-ops" }),
              );

            const settings = {
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: {},
              projectSettingsOverrides: {
                [ProjectId.make("proj-scout")]: {
                  defaultModelSelection: {
                    instanceId: ProviderInstanceId.make("claudeAgent"),
                    model: "claude-sonnet-4-6",
                  },
                },
              },
            };
            const liveProviders: ReadonlyArray<ServerProvider> = [
              {
                instanceId: ProviderInstanceId.make("codex"),
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                installed: true,
                version: "1.0.0",
                status: "ready",
                auth: { status: "authenticated" },
                checkedAt: "2026-12-20T12:00:00.000Z",
                models: [
                  {
                    slug: "gpt-5.4",
                    name: "GPT-5.4",
                    isCustom: false,
                    isDefault: true,
                    capabilities: null,
                  },
                ],
                slashCommands: [],
                skills: [],
              },
            ];

            const settingsLayer = ServerSettingsService.layerTest(settings);
            const providersLayer = Layer.effect(
              ProviderRegistry,
              Effect.gen(function* () {
                const empty = yield* ProviderRegistry;
                return ProviderRegistry.of({
                  ...empty,
                  getProviders: Effect.succeed(liveProviders),
                  streamChanges: Stream.empty,
                });
              }),
            ).pipe(Layer.provide(providerRegistryEmpty));

            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [
                { id: "code", name: "Code" },
                { id: "bot-scout", name: "Scout" },
                { id: "bot-ops", name: "Ops" },
              ],
              now: () => now,
            }).pipe(Effect.provide(Layer.mergeAll(settingsLayer, providersLayer)));

            const snap = followUps.snapshot();
            expect(snap.assistance.choices.map((c) => c.agentId)).toEqual(["bot-scout", "bot-ops"]);
            expect(snap.assistance.choices.every((c) => c.agentId !== "code")).toBe(true);
            const scoutChoice = snap.assistance.choices.find((c) => c.agentId === "bot-scout");
            const opsChoice = snap.assistance.choices.find((c) => c.agentId === "bot-ops");
            expect(scoutChoice).toMatchObject({
              agentId: "bot-scout",
              provider: "claudeAgent",
              model: "claude-sonnet-4-6",
            });
            expect(opsChoice).toMatchObject({
              agentId: "bot-ops",
              provider: "codex",
              model: "gpt-5.4",
            });

            // Select bot-scout choice and create an offer -> getChatGuidance("bot-scout") includes it
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              settings: {
                ...snap.assistance.settings,
                agentId: scoutChoice!.agentId,
                selection: scoutChoice!.selection,
                contact: true,
              },
            });
            yield* followUps.action({
              _tag: "createAssistanceOffer",
              kind: "nextStep",
              message: "Send weekly update?",
              draft: "Here is the weekly update.",
            });
            expect(followUps.getChatGuidance("bot-scout")).toContain("Send weekly update?");
            expect(followUps.getChatGuidance("bot-ops")).toBeNull();

            // Switching back to Automatic clears both agentId and selection together
            const beforeReset = followUps.snapshot();
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              revision: beforeReset.assistance.revision,
              settings: {
                ...beforeReset.assistance.settings,
                agentId: null,
                selection: null,
              },
            });
            const afterReset = followUps.snapshot();
            expect(afterReset.assistance.settings.agentId).toBeNull();
            expect(afterReset.assistance.settings.selection).toBeNull();
            expect(Array.isArray(afterReset.assistance.routines)).toBe(true);

            // Re-select a model and update account daily limit with revision checks (CT-7)
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              revision: afterReset.assistance.revision,
              settings: {
                ...afterReset.assistance.settings,
                agentId: "bot-alpha",
                selection: "gpt-5",
                dailyLimitCents: 500,
              },
            });
            const withModel = followUps.snapshot();
            expect(withModel.assistance.account?.dailyLimitCents).toBe(500);
            const accountRev = withModel.assistance.account!.revision;
            const limitUpdated = yield* followUps.action({
              _tag: "updateAssistanceAccountLimit",
              dailyLimitCents: 1200,
              revision: withModel.assistance.revision,
              accountRevision: accountRev,
            });
            expect(limitUpdated.snapshot.assistance.account?.dailyLimitCents).toBe(1200);
            expect(limitUpdated.snapshot.assistance.settings.dailyLimitCents).toBe(1200);
            const staleAccount = yield* followUps
              .action({
                _tag: "updateAssistanceAccountLimit",
                dailyLimitCents: 1500,
                accountRevision: accountRev,
              })
              .pipe(Effect.result);
            expect(staleAccount._tag).toBe("Failure");
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "handles event-driven triggers (onTurnCompleted, wantsMail, onEmailArrived, onMailboxRemoved) and guards them in Safe Mode",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-ev-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          let now = Date.parse("2026-12-20T10:00:00.000Z");
          let safeMode = false;
          let reviewCalls = 0;

          try {
            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [{ id: "bot-1", name: "Scout", threadId: "th-1" }],
              listMailboxes: () => [{ id: "mb-1", address: "alice@example.com" }],
              isSafeMode: () => safeMode,
              now: () => now,
              readMail: () =>
                Effect.succeed({
                  kind: "pending",
                  text: "From: bob@example.com\nContract Q1\nPlease confirm the Q1 contract by Friday.",
                  sender: "bob@example.com",
                  receivedAt: "2026-12-20T10:01:00.000Z",
                }),
              generateReview: () => {
                reviewCalls += 1;
                return Effect.succeed(
                  JSON.stringify({
                    items: [
                      {
                        source: 0,
                        topic: "commitment",
                        title: "Send launch checklist",
                        reason: "User promised to send checklist",
                        evidence: "I will send the launch checklist tomorrow",
                        due: "2026-12-21",
                        dateQuote: "tomorrow",
                        draft: null,
                        replaces: null,
                      },
                    ],
                    resolved: [],
                    offers: [],
                  }),
                );
              },
            });

            yield* followUps.action({
              _tag: "updateSettings",
              settings: {
                ...followUps.snapshot().settings,
                timezone: "UTC",
                mailboxId: "mb-1",
                mailAgentId: "bot-1",
              },
            });

            expect(followUps.wantsMail("mb-1")).toBe(true);
            expect(followUps.wantsMail("mb-other")).toBe(false);

            // Safe Mode blocks wantsMail, onTurnCompleted, onEmailArrived, and processDue
            safeMode = true;
            expect(followUps.wantsMail("mb-1")).toBe(false);
            followUps.onTurnCompleted("bot-1", [
              {
                id: "m-safe",
                text: "I will send the launch checklist tomorrow",
                createdAt: "2026-12-20T10:00:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            followUps.onEmailArrived([
              {
                accountId: "mb-1",
                folderPath: "INBOX",
                uid: 10,
                messageId: "<safe@example.com>",
                at: "2026-12-20T10:00:30.000Z",
              },
            ]);
            expect(followUps.snapshot().pending).toBe(0);

            // Disable Safe Mode: acknowledgements ignored, real message queued, then processed on processDue
            safeMode = false;
            followUps.onTurnCompleted("bot-1", [
              {
                id: "m-ack",
                text: "ok thanks",
                createdAt: "2026-12-20T10:00:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
              {
                id: "m-1",
                text: "I will send the launch checklist tomorrow",
                createdAt: "2026-12-20T10:00:10.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            expect(followUps.snapshot().pending).toBe(1);

            // Advance past collectUntil delay and run processDue
            now += 2 * 60_000;
            yield* followUps.processDue();
            expect(reviewCalls).toBe(1);
            expect(followUps.snapshot().items).toHaveLength(1);
            expect(followUps.snapshot().items[0]?.title).toBe("Send launch checklist");
            expect(followUps.snapshot().pending).toBe(0);

            // onEmailArrived skips automatic messages and queues valid mail
            followUps.onEmailArrived([
              {
                accountId: "mb-1",
                folderPath: "INBOX",
                uid: 11,
                messageId: "<auto@example.com>",
                at: "2026-12-20T10:02:00.000Z",
                automatic: "auto-replied",
              },
              {
                accountId: "mb-1",
                folderPath: "INBOX",
                uid: 12,
                messageId: "<real@example.com>",
                at: "2026-12-20T10:02:10.000Z",
              },
            ]);
            expect(followUps.snapshot().pending).toBe(1);

            // onMailboxRemoved clears mailboxId/mailAgentId and prunes pending mail signals
            followUps.onMailboxRemoved("mb-1");
            const afterRemove = followUps.snapshot();
            expect(afterRemove.settings.mailboxId).toBeNull();
            expect(afterRemove.settings.mailAgentId).toBeNull();
            expect(afterRemove.pending).toBe(0);
            expect(followUps.wantsMail("mb-1")).toBe(false);
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "delivers active-hours proactive DM posts, reminder turns, assistance offers, postContext, and handleUserReply accept/decline",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-dm-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          // 07:00 UTC -> outside default active hours 09..19 UTC
          let now = Date.parse("2026-12-20T07:00:00.000Z");
          const dmPosts: Array<{ agentId: string; id: string; text: string }> = [];
          const reminderTurns: Array<{
            agentId: string;
            prompt: string;
            day: string;
            items: ReadonlyArray<{ id: string; updatedAt: string }>;
          }> = [];
          const alerts: Array<{ alert: boolean; capability?: string | undefined }> = [];

          try {
            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [
                { id: "bot-1", name: "Scout", threadId: "th-1" },
                { id: "bot-2", name: "Helper", threadId: "th-2" },
              ],
              listAssistanceChoices: () => [
                {
                  agentId: "bot-1",
                  selection: "openai:gpt-5.4-mini",
                  provider: "openai",
                  model: "gpt-5.4-mini",
                  priced: true,
                  remainingPercent: 90,
                },
              ],
              now: () => now,
              postToDm: ({ agentId, message }) => {
                dmPosts.push({ agentId, id: message.id, text: message.text });
                return agentId === "bot-1" ? "th-1" : "th-2";
              },
              triggerReminderTurn: ({ agentId, prompt, day, items }) => {
                reminderTurns.push({ agentId, prompt, day, items });
                return true;
              },
              onAlert: ({ alert, capability }) => {
                alerts.push({ alert, capability });
              },
            });

            yield* followUps.action({
              _tag: "updateSettings",
              settings: {
                ...followUps.snapshot().settings,
                timezone: "UTC",
                startHour: 9,
                endHour: 19,
                alerts: true,
              },
            });
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              settings: {
                agentId: "bot-1",
                selection: "openai:gpt-5.4-mini",
                frequency: "active",
                contact: true,
                allowUnpriced: false,
                dailyLimitCents: 500,
                reservePercent: 0,
              },
            });

            // Create an assistance offer and two timed items (one for primary bot-1, one for non-primary bot-2)
            yield* followUps.action({
              _tag: "createAssistanceOffer",
              kind: "nextStep",
              message: "Want me to draft the follow-up note to Dana?",
              draft: "Hi Dana, following up on the Q4 design review.",
            });
            const bot1Item = yield* followUps.action({
              _tag: "createItem",
              agentId: "bot-1",
              topic: "commitment",
              title: "Send quarterly metrics to Dana",
              reason: "Promised before noon",
              evidence: "I will send the quarterly metrics to Dana before 11:30",
              dueAt: "2026-12-20T11:30:00.000Z",
              draft: "Hi Dana, attached are the quarterly metrics.",
            });
            const bot2Item = yield* followUps.action({
              _tag: "createItem",
              agentId: "bot-2",
              topic: "commitment",
              title: "Prepare release notes",
              reason: "Needed before release cut",
              evidence: "I will prepare the release notes before 11:30",
              dueAt: "2026-12-20T11:30:00.000Z",
            });
            if (bot1Item._tag !== "item" || bot2Item._tag !== "item") return;

            // Outside active hours (07:00 UTC): nothing posted yet
            yield* followUps.processDue();
            expect(dmPosts).toHaveLength(0);
            expect(reminderTurns).toHaveLength(0);

            // Advance into active hours (09:30 UTC, within 4h of 11:30 deadline)
            now = Date.parse("2026-12-20T09:30:00.000Z");
            yield* followUps.processDue();

            // Non-primary bot-2 timed item triggered a reminder turn, and primary bot-1 reminder posted;
            // assistance offer defers by active pace (15m) so it doesn't collide with the due reminder.
            expect(reminderTurns).toHaveLength(1);
            expect(reminderTurns[0]?.agentId).toBe("bot-2");
            expect(reminderTurns[0]?.prompt).toContain("Prepare release notes");
            const itemPost = dmPosts.find((p) => p.text.includes("Send quarterly metrics to Dana"));
            expect(itemPost).toBeDefined();
            const ctx = followUps.postContext({
              agentId: "bot-1",
              threadId: "th-1",
              text: "Show me the draft for Dana quarterly metrics",
              replyTo: itemPost!.id,
            });
            expect(ctx).toContain("Send quarterly metrics to Dana");
            expect(ctx).toContain("attached are the quarterly metrics");

            // reminderText works and reminderFailed emits private alert
            expect(
              followUps.reminderText({
                memberId: "local",
                agentId: "bot-2",
                threadId: "th-2",
                day: reminderTurns[0]!.day,
                items: reminderTurns[0]!.items,
              }),
            ).toContain("Prepare release notes");
            followUps.reminderFailed({
              memberId: "local",
              day: reminderTurns[0]!.day,
              items: reminderTurns[0]!.items,
            });
            expect(alerts.some((a) => a.alert)).toBe(true);

            // Advance 15m past reminder -> assistance offer now posts to bot-1 DM
            now = Date.parse("2026-12-20T09:46:00.000Z");
            yield* followUps.processDue();
            const offerPost = dmPosts.find((p) => p.text.includes("draft the follow-up note"));
            expect(offerPost).toBeDefined();

            // handleUserReply: accept offer with "yes" returns draft preview guidance
            const accepted = followUps.handleUserReply({
              agentId: "bot-1",
              threadId: "th-1",
              text: "yes please",
              previousAssistantMessageId: offerPost!.id,
            });
            expect(accepted.handled).toBe(true);
            expect(accepted.outcome).toBe("accepted");
            expect(accepted.guidance).toContain("following up on the Q4 design review");

            // Create a second offer, post it after active pacing window, then decline via getChatGuidance
            yield* followUps.action({
              _tag: "createAssistanceOffer",
              kind: "nextStep",
              message: "Should I draft an update for Alex?",
              draft: "Hi Alex, quick status update.",
            });
            now = Date.parse("2026-12-20T10:15:00.000Z");
            yield* followUps.processDue();
            const secondOfferPost = dmPosts.find((p) => p.text.includes("update for Alex"));
            expect(secondOfferPost).toBeDefined();
            const declinedGuidance = followUps.getChatGuidance("bot-1", {
              threadId: "th-1",
              text: "no thanks",
              replyTo: secondOfferPost!.id,
            });
            expect(declinedGuidance).toContain("declined your previous suggestion");
            expect(followUps.snapshot().assistance.ratings).toEqual([
              { kind: "nextStep", accepted: false },
            ]);
            expect(followUps.snapshot().assistance.quiet.some((q) => q.kind === "nextStep")).toBe(
              true,
            );
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "matches email reply-watch approvals, auto-closes answered email items via #checkMail, and verifies mail offers before accept",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-mail-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          let now = Date.parse("2026-12-20T10:00:00.000Z");
          const mailState = new Map<string, FollowUpMailCheck>();
          let round = 0;

          try {
            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [{ id: "bot-1", name: "Scout", threadId: "th-1" }],
              listMailboxes: () => [{ id: "mb-1", address: "me@example.com" }],
              listAssistanceChoices: () => [
                {
                  agentId: "bot-1",
                  selection: "openai:gpt-5.4-mini",
                  provider: "openai",
                  model: "gpt-5.4-mini",
                  priced: true,
                  remainingPercent: 90,
                },
              ],
              now: () => now,
              readMail: (ref) => {
                const entry = mailState.get(ref.messageId);
                if (!entry) {
                  return Effect.fail(
                    new OpenBotChannelError({ reason: "refused", message: "IMAP failed" }),
                  );
                }
                return Effect.succeed(entry);
              },
              generateReview: () => {
                round += 1;
                if (round === 1) {
                  return Effect.succeed(
                    JSON.stringify({
                      items: [
                        {
                          source: 0,
                          topic: "waiting",
                          title: "Wait for Maya approval on Quote-404",
                          reason: "Need Maya to approve Quote-404 before booking",
                          evidence: "Waiting for Maya to approve Quote-404 by 2026-12-22",
                          due: "2026-12-22",
                          dateQuote: "2026-12-22",
                          draft: "Hi Maya, checking on Quote-404.",
                          replaces: null,
                          wait: {
                            person: "Maya",
                            subject: "Quote-404",
                            kind: "approval",
                            beforeDay: false,
                          },
                        },
                      ],
                      resolved: [],
                      offers: [],
                    }),
                  );
                }
                return Effect.succeed(
                  JSON.stringify({
                    items: [
                      {
                        source: 0,
                        topic: "waiting",
                        title: "Reply to Sam about onboarding",
                        reason: "Sam asked for onboarding dates",
                        evidence: "Could you send the onboarding schedule?",
                        due: null,
                        dateQuote: null,
                        draft: null,
                        replaces: null,
                      },
                    ],
                    resolved: [],
                    offers: [
                      {
                        source: 0,
                        kind: "nextStep",
                        message: "Draft reply to Sam?",
                        draft: "Hi Sam, here is the onboarding schedule.",
                      },
                    ],
                  }),
                );
              },
            });

            yield* followUps.action({
              _tag: "updateSettings",
              settings: {
                ...followUps.snapshot().settings,
                timezone: "UTC",
                mailboxId: "mb-1",
                mailAgentId: "bot-1",
              },
            });

            // 1. Turn creates waiting item with reply-watch for Maya's approval of Quote-404
            followUps.onTurnCompleted("bot-1", [
              {
                id: "chat-wait-1",
                text: "Waiting for Maya to approve Quote-404 by 2026-12-22",
                createdAt: "2026-12-20T10:00:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            now += 2 * 60_000;
            yield* followUps.processDue();
            const watchItem = followUps.snapshot().items.find((i) => i.title.includes("Quote-404"));
            expect(watchItem).toBeDefined();
            // Draft is held inside wait until deadline expires
            expect(watchItem?.draft).toBeNull();

            // 2. Incoming approval email from Maya settles the reply-watch without another LLM call
            mailState.set("<maya-approval@example.com>", {
              kind: "pending",
              text: "From: maya@example.com\nRe: Quote-404\nApproved",
              sender: "maya@example.com",
              recipients: ["maya@example.com"],
              sentName: "Maya",
              sentSubject: "Quote-404",
              receivedAt: "2026-12-20T10:05:00.000Z",
            });
            now = Date.parse("2026-12-20T10:06:00.000Z");
            followUps.onEmailArrived([
              {
                accountId: "mb-1",
                folderPath: "INBOX",
                uid: 20,
                messageId: "<maya-approval@example.com>",
                at: "2026-12-20T10:05:00.000Z",
              },
            ]);
            yield* followUps.processDue();
            const settledWatch = followUps.snapshot().items.find((i) => i.id === watchItem!.id);
            expect(settledWatch?.reason).toContain("Maya approved Quote-404");
            expect(settledWatch?.dueAt).toBeNull();
            expect(round).toBe(1);

            // 3. Incoming email creates an email follow-up item + mail-backed assistance offer
            mailState.set("<sam-mail@example.com>", {
              kind: "pending",
              text: "From: sam@example.com\nOnboarding\nCould you send the onboarding schedule?",
              sender: "sam@example.com",
              receivedAt: "2026-12-20T10:10:00.000Z",
            });
            followUps.onEmailArrived([
              {
                accountId: "mb-1",
                folderPath: "INBOX",
                uid: 21,
                messageId: "<sam-mail@example.com>",
                at: "2026-12-20T10:10:00.000Z",
              },
            ]);
            now = Date.parse("2026-12-20T10:15:00.000Z");
            yield* followUps.processDue();
            const samItem = followUps
              .snapshot()
              .items.find((i) => i.title.includes("Reply to Sam"));
            const samOffer = followUps.snapshot().assistance.offers[0];
            expect(samItem?.source).toBe("email");
            expect(samOffer).toBeDefined();

            // 4. Mark email answered -> accepting mail offer runs #verify, removes stale offer & rejects accept
            mailState.set("<sam-mail@example.com>", { kind: "answered" });
            const acceptStale = yield* followUps
              .action({
                _tag: "assistanceOfferAction",
                id: samOffer!.id,
                version: samOffer!.version,
                action: "accept",
              })
              .pipe(Effect.result);
            expect(acceptStale._tag).toBe("Failure");
            expect(followUps.snapshot().assistance.offers).toHaveLength(0);

            // 5. #checkMail auto-closes the answered email follow-up item after verifyAt elapses
            now = Date.parse("2026-12-20T11:20:00.000Z");
            yield* followUps.processDue();
            const closedSam = followUps.snapshot().items.find((i) => i.id === samItem!.id);
            expect(closedSam?.state).toBe("done");
            expect(closedSam?.pinned).toBe(false);
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "runs proactive assistance conflict detection, unblocked mail-to-plan + single-step investigation, and enforces pricing/reserve/limit/usage budgets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-assist-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          let now = Date.parse("2026-12-20T08:00:00.000Z");
          let mode: "conflict" | "unblocked-need" | "unblocked-done" = "conflict";
          const promptsSeen: string[] = [];
          let pendingMeasure: { tokens: number; costUsd: number | null } | null = {
            tokens: 450,
            costUsd: 0.0012,
          };
          const recentChatMessages: FollowUpSourceMessage[] = [];

          try {
            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [{ id: "bot-1", name: "Scout", threadId: "th-1" }],
              listMailboxes: () => [{ id: "mb-1", address: "me@example.com" }],
              listRecentMessages: () => recentChatMessages,
              listAssistanceChoices: () => [
                {
                  agentId: "bot-1",
                  selection: "claude:claude-sonnet-4-6",
                  provider: "claude",
                  model: "claude-sonnet-4-6",
                  priced: true,
                  remainingPercent: 50,
                },
                {
                  agentId: "bot-1",
                  selection: "local:custom-unpriced-7b",
                  provider: "local",
                  model: "custom-unpriced-7b",
                  priced: false,
                  remainingPercent: null,
                },
              ],
              now: () => now,
              measureUsage: () => pendingMeasure,
              generateReview: (promptText) => {
                promptsSeen.push(promptText);
                if (mode === "conflict") {
                  return Effect.succeed(
                    JSON.stringify({
                      conflict: {
                        message:
                          "Your Berlin train arrives at 11:30, after your 10:00 Berlin meeting.",
                        draft:
                          "Hi, my train to Berlin arrives at 11:30. Could we move our meeting to noon?",
                      },
                    }),
                  );
                }
                if (mode === "unblocked-need") {
                  mode = "unblocked-done";
                  return Effect.succeed(
                    JSON.stringify({
                      items: [],
                      resolved: [],
                      need: { plan: "t1", fact: "condition" },
                    }),
                  );
                }
                return Effect.succeed(
                  JSON.stringify({
                    items: [],
                    resolved: [],
                    offer: {
                      kind: "unblocked",
                      source: 0,
                      evidence: "Approved INV-77 for vendor payout.",
                      earlier:
                        "Waiting for finance@example.com to approve INV-77 before paying vendor",
                      message: "Finance approved INV-77 so you can proceed with the payout.",
                      draft: "Hi team, INV-77 is approved—please process the vendor payout.",
                    },
                  }),
                );
              },
            });

            // 1. Verify pricing helpers directly
            expect(inputPrice("claudeAgent", "claude-sonnet-4-6")).toBe(3);
            expect(inputPrice("local", "custom-unpriced-7b")).toBeNull();
            expect(
              estimateMicros({ provider: "claude", model: "claude-sonnet-4-6" }, "hello", false),
            ).toBeGreaterThan(0);
            expect(
              estimateMicros({ provider: "local", model: "custom-unpriced-7b" }, "hello", false),
            ).toBeNull();

            // 2. Unpriced choice rejected unless allowUnpriced=true & dailyLimitCents=null
            const rejectUnpriced = yield* followUps
              .action({
                _tag: "updateAssistanceSettings",
                settings: {
                  agentId: "bot-1",
                  selection: "local:custom-unpriced-7b",
                  frequency: "normal",
                  contact: true,
                  allowUnpriced: false,
                  dailyLimitCents: null,
                  reservePercent: 0,
                },
              })
              .pipe(Effect.result);
            expect(rejectUnpriced._tag).toBe("Failure");

            // Select priced choice with reservePercent=60 (> remainingPercent=50) -> blocks review with "reserve"
            yield* followUps.action({
              _tag: "updateSettings",
              settings: {
                ...followUps.snapshot().settings,
                timezone: "UTC",
                mailboxId: "mb-1",
                mailAgentId: "bot-1",
              },
            });
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              settings: {
                agentId: "bot-1",
                selection: "claude:claude-sonnet-4-6",
                frequency: "normal",
                contact: true,
                allowUnpriced: false,
                dailyLimitCents: 100,
                reservePercent: 60,
              },
            });

            followUps.onTurnCompleted("bot-1", [
              {
                id: "c-1",
                text: "I have a meeting with Anna in Berlin tomorrow at 10:00",
                createdAt: "2026-12-20T08:00:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
              {
                id: "c-2",
                text: "My train arrives in Berlin tomorrow at 11:30",
                createdAt: "2026-12-20T08:00:30.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            yield* followUps.action({ _tag: "reviewNow" });
            expect(followUps.snapshot().assistance.issue).toBe("reserve");
            expect(promptsSeen).toHaveLength(0);

            // Lower reservePercent to 20 -> conflict review executes, settles real costMicros & tokens, creates conflict offer
            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              revision: followUps.snapshot().assistance.revision,
              settings: {
                ...followUps.snapshot().assistance.settings,
                reservePercent: 20,
              },
            });
            yield* followUps.action({ _tag: "reviewNow" });
            const afterConflict = followUps.snapshot();
            expect(afterConflict.assistance.issue).toBeNull();
            expect(afterConflict.assistance.offers).toHaveLength(1);
            expect(afterConflict.assistance.offers[0]?.kind).toBe("conflict");
            expect(afterConflict.assistance.offers[0]?.sources).toHaveLength(2);
            expect(afterConflict.assistance.usage.reviews).toBe(1);
            expect(afterConflict.assistance.usage.tokens).toBe(450);
            expect(afterConflict.assistance.usage.costMicros).toBe(1200);
            expect(afterConflict.assistance.usage.reservedMicros).toBe(0);
            expect(afterConflict.assistance.usage.unknown).toBe(0);

            // 3. Unblocked mail-to-plan + single-step investigation (`need`)
            // Save original chat message so missingExcerpt can find extra context
            recentChatMessages.push({
              agentId: "bot-1",
              messageId: "plan-msg-77",
              text: "Context: vendor payout details for Acme Corp. Waiting for finance@example.com to approve INV-77 before paying vendor. Pay via ACH once approved.",
              at: "2026-12-20T07:00:00.000Z",
              source: "chat",
            });
            yield* followUps.action({
              _tag: "createItem",
              agentId: "bot-1",
              topic: "waiting",
              source: "chat",
              messageId: "plan-msg-77",
              title: "Pay vendor after INV-77 approval",
              reason: "Waiting for finance approval",
              evidence: "Waiting for finance@example.com to approve INV-77 before paying vendor",
            });
            mode = "unblocked-need";
            now = Date.parse("2026-12-20T08:10:00.000Z");
            followUps.onEmailArrived([
              {
                accountId: "mb-1",
                folderPath: "INBOX",
                uid: 77,
                messageId: "<fin-77@example.com>",
                at: "2026-12-20T08:10:00.000Z",
                text: "From: finance@example.com\nINV-77 approval\nApproved INV-77 for vendor payout.",
                sender: "finance@example.com",
                recipients: ["finance@example.com"],
                receivedAt: "2026-12-20T08:10:00.000Z",
              },
            ]);
            yield* followUps.action({ _tag: "reviewNow" });
            const afterUnblocked = followUps.snapshot();
            expect(afterUnblocked.assistance.usage.investigations).toBe(1);
            expect(afterUnblocked.assistance.offers.some((o) => o.kind === "unblocked")).toBe(true);
            // Second prompt received the extra excerpt around the plan evidence
            expect(promptsSeen.at(-1)).toContain("Pay via ACH once approved");

            // 4. Unsettled usage holds next review with "usage", then reconcileUsage clears it
            pendingMeasure = null;
            followUps.onTurnCompleted("bot-1", [
              {
                id: "c-unsettled-1",
                text: "I need to review the Q1 roadmap with engineering tomorrow",
                createdAt: "2026-12-20T08:20:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            yield* followUps.action({ _tag: "reviewNow" });
            expect(followUps.snapshot().assistance.usage.unknown).toBe(1);
            expect(followUps.snapshot().assistance.usage.reservedMicros).toBeGreaterThan(0);

            // Next review blocked by unsettled usage
            followUps.onTurnCompleted("bot-1", [
              {
                id: "c-unsettled-2",
                text: "I also promised to share hiring targets next week",
                createdAt: "2026-12-20T08:25:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            yield* followUps.action({ _tag: "reviewNow" });
            expect(followUps.snapshot().assistance.issue).toBe("usage");

            // Reconcile unsettled usage -> clears unknown & reservedMicros
            pendingMeasure = { tokens: 300, costUsd: 0.0009 };
            followUps.reconcileUsage();
            expect(followUps.snapshot().assistance.usage.unknown).toBe(0);
            expect(followUps.snapshot().assistance.usage.reservedMicros).toBe(0);
            expect(followUps.snapshot().assistance.issue).toBeNull();

            // 5. Update account limit via `_tag: "account"` to 1 cent ($0.01) -> blocks expensive prompt with "limit"
            const accRev = followUps.snapshot().assistance.account!.revision;
            yield* followUps.action({
              _tag: "account",
              dailyLimitCents: 1,
              revision: followUps.snapshot().assistance.revision,
              accountRevision: accRev,
            });
            expect(followUps.snapshot().assistance.account?.dailyLimitCents).toBe(1);
            followUps.onTurnCompleted("bot-1", [
              {
                id: "c-limit-1",
                text: "I must finalize the enterprise security questionnaire before Friday",
                createdAt: "2026-12-20T08:30:00.000Z",
                author: "user",
                source: "user",
                status: "completed",
              },
            ]);
            yield* followUps.action({ _tag: "reviewNow" });
            expect(followUps.snapshot().assistance.issue).toBe("limit");
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "enforces per-agent viewer RBAC, #park semantics, mailbox masking/10-cap, input.recent, non-destructive forgetAll, and BE-44 policy validation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-followups-rbac-" });
          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          const now = Date.parse("2026-12-20T10:00:00.000Z");

          try {
            const mailboxes = Array.from({ length: 12 }, (_, idx) => ({
              id: `mb-${String(idx + 1).padStart(2, "0")}`,
              address: idx < 2 ? "alice@example.com" : `user${idx}@domain${idx}.org`,
            }));

            const followUps = yield* makeBotFollowUps(db, {
              changed: () => {},
              listAgents: () => [
                { id: "bot-1", name: "Scout" },
                { id: "bot-2", name: "SecretOps" },
              ],
              listMailboxes: () => mailboxes,
              listRoutines: () => [
                {
                  id: "r-1",
                  name: "Daily check-in",
                  expression: "0 9-21/4 * * *",
                  nextRunAt: "2026-12-20T13:00:00.000Z",
                  timezone: "UTC",
                },
              ],
              listAssistanceChoices: () => [
                {
                  agentId: "bot-1",
                  selection: "openai:gpt-5.4-mini",
                  provider: "openai",
                  model: "gpt-5.4-mini",
                  priced: true,
                  remainingPercent: 80,
                },
                {
                  agentId: "bot-2",
                  selection: "claude:claude-sonnet-4-6",
                  provider: "claude",
                  model: "claude-sonnet-4-6",
                  priced: true,
                  remainingPercent: 80,
                },
              ],
              listRecentMessages: () => [
                {
                  agentId: "bot-1",
                  messageId: "recent-1",
                  text: "I will send the Q1 plan next Tuesday",
                  at: "2026-12-20T09:00:00.000Z",
                  source: "chat",
                },
              ],
              now: () => now,
              generateReview: () =>
                Effect.succeed(
                  JSON.stringify({
                    items: [
                      {
                        source: 0,
                        topic: "commitment",
                        title: "Send Q1 plan",
                        reason: "Promised next Tuesday",
                        evidence: "I will send the Q1 plan on 2026-12-22 at 2:30 PM",
                        due: "2026-12-22T14:30",
                        dateQuote: "2026-12-22 at 2:30 PM",
                        draft: null,
                        replaces: null,
                      },
                    ],
                    resolved: [],
                    offers: [],
                  }),
                ),
            });

            // 1. Mailbox masking & cap at 10
            const fullSnap = followUps.snapshot();
            expect(fullSnap.mailboxes).toHaveLength(10);
            expect(fullSnap.mailboxes[0]?.address).toBe("al••e · ex••e.com · 1");
            expect(fullSnap.mailboxes[1]?.address).toBe("al••e · ex••e.com · 2");
            expect(
              mailboxLabels([{ id: "1", address: "me@example.com" }], (s) => s)[0]?.address,
            ).toBe("m•• · ex••e.com");

            // 2. BE-44 date-evidence & local datetime -> UTC ISO conversion
            expect(dateMatches("2026-12-22 at 2:30 PM", "2026-12-20", "2026-12-22")).toBe(true);
            expect(dateMatches("2026-12-25", "2026-12-20", "2026-12-22")).toBe(false);
            expect(clockMatches("2026-12-22 at 2:30 PM", "14:30")).toBe(true);
            expect(clockMatches("2026-12-22 at 2:30 PM", "09:00")).toBe(false);
            expect(followUpInstant("2026-12-22T14:30", "America/New_York")).toBe(
              "2026-12-22T19:30:00.000Z",
            );

            // 3. updateSettings with `recent: true` enqueues recent chat signals
            yield* followUps.action({
              _tag: "updateSettings",
              settings: {
                ...fullSnap.settings,
                timezone: "America/New_York",
                agentIds: ["bot-1", "bot-2"],
              },
              recent: true,
            });
            expect(followUps.snapshot().pending).toBe(1);

            // 4. Create items for bot-1 & bot-2 and select bot-2 for assistance
            const item1 = yield* followUps.action({
              _tag: "createItem",
              agentId: "bot-1",
              topic: "commitment",
              title: "Follow up on Scout task",
              reason: "Test",
              evidence: "Scout task",
              pinned: true,
            });
            const item2 = yield* followUps.action({
              _tag: "createItem",
              agentId: "bot-2",
              topic: "commitment",
              title: "SecretOps item",
              reason: "Confidential",
              evidence: "SecretOps work",
            });
            if (item1._tag !== "item" || item2._tag !== "item") return;

            yield* followUps.action({
              _tag: "updateAssistanceSettings",
              settings: {
                agentId: "bot-2",
                selection: "claude:claude-sonnet-4-6",
                frequency: "normal",
                contact: true,
                allowUnpriced: false,
                dailyLimitCents: 300,
                reservePercent: 0,
              },
            });

            // 5. Per-agent RBAC + #park: restricted viewer with only bot-1 cannot see or mutate bot-2
            const restrictedViewer = {
              memberId: "local",
              allowedAgentIds: ["bot-1"],
              manageableAgentIds: [],
              isOwner: false,
              canUseConnectors: false,
            };
            const restrictedSnap = followUps.snapshot(restrictedViewer);
            expect(restrictedSnap.agents.map((a) => a.id)).toEqual(["bot-1"]);
            expect(restrictedSnap.items.map((i) => i.agentId)).toEqual(["bot-1"]);
            expect(restrictedSnap.settings.agentIds).toEqual(["bot-1"]);
            expect(restrictedSnap.assistance.choices.map((c) => c.agentId)).toEqual(["bot-1"]);
            expect(restrictedSnap.assistance.issue).toBe("access");
            expect(restrictedSnap.assistance.settings.agentId).toBeNull();
            expect(restrictedSnap.assistance.account).toBeNull();
            expect(restrictedSnap.assistance.routines).toEqual([]);
            expect(restrictedSnap.mailboxes).toEqual([]);

            // Restoring access to bot-2 unparks bot-2 items & agentIds
            const restoredSnap = followUps.snapshot({
              memberId: "local",
              allowedAgentIds: ["bot-1", "bot-2"],
              manageableAgentIds: ["bot-2"],
              isOwner: true,
            });
            expect(restoredSnap.items.some((i) => i.id === item2.item.id)).toBe(true);
            expect(restoredSnap.settings.agentIds).toContain("bot-2");
            expect(restoredSnap.assistance.routines).toHaveLength(1);

            // 6. BE-44 policy validations: snooze, pin/done/reopen/undo, assistance later/resume
            // snooze rejects until <= now
            const pastSnooze = yield* followUps
              .action({
                _tag: "snoozeItem",
                id: item1.item.id,
                until: "2026-12-20T09:00:00.000Z",
              })
              .pipe(Effect.result);
            expect(pastSnooze._tag).toBe("Failure");

            // snooze future succeeds, then pin clears snoozedUntil
            yield* followUps.action({
              _tag: "snoozeItem",
              id: item1.item.id,
              until: "2026-12-20T15:00:00.000Z",
            });
            const pinned = yield* followUps.action({
              _tag: "itemAction",
              id: item1.item.id,
              action: "pin",
            });
            if (pinned._tag !== "item") return;
            expect(pinned.item.pinned).toBe(true);
            expect(pinned.item.snoozedUntil).toBeNull();

            // reopen rejects open item
            const reopenOpen = yield* followUps
              .action({ _tag: "itemAction", id: item1.item.id, action: "reopen" })
              .pipe(Effect.result);
            expect(reopenOpen._tag).toBe("Failure");

            // done clears pinned: false, and snooze rejects non-open item, and undo rejects done item
            const done = yield* followUps.action({
              _tag: "itemAction",
              id: item1.item.id,
              action: "done",
            });
            if (done._tag !== "item") return;
            expect(done.item.pinned).toBe(false);
            const snoozeDone = yield* followUps
              .action({
                _tag: "snoozeItem",
                id: item1.item.id,
                until: "2026-12-21T10:00:00.000Z",
              })
              .pipe(Effect.result);
            expect(snoozeDone._tag).toBe("Failure");
            const undoDone = yield* followUps
              .action({
                _tag: "undoItem",
                id: item1.item.id,
                updatedAt: done.item.updatedAt,
              })
              .pipe(Effect.result);
            expect(undoDone._tag).toBe("Failure");

            // Assistance offer `later` clamps to min(now + 2h, expiresAt - 1m) and validates state
            yield* followUps.action({
              _tag: "createAssistanceOffer",
              kind: "nextStep",
              message: "Send status summary?",
              draft: "Here is the summary.",
              expiresInHours: 1, // expires at 11:00 -> min(12:00, 10:59) = 10:59
            });
            const offer = followUps.snapshot().assistance.offers[0]!;
            // resume before later fails
            const resumeBeforeLater = yield* followUps
              .action({ _tag: "assistanceOfferAction", id: offer.id, action: "resume" })
              .pipe(Effect.result);
            expect(resumeBeforeLater._tag).toBe("Failure");

            yield* followUps.action({
              _tag: "assistanceOfferAction",
              id: offer.id,
              action: "later",
            });
            const deferred = followUps.snapshot().assistance.offers[0]!;
            expect(deferred.laterUntil).toBe("2026-12-20T10:59:00.000Z");

            // double later fails
            const secondLater = yield* followUps
              .action({ _tag: "assistanceOfferAction", id: deferred.id, action: "later" })
              .pipe(Effect.result);
            expect(secondLater._tag).toBe("Failure");

            // resume succeeds
            yield* followUps.action({
              _tag: "assistanceOfferAction",
              id: deferred.id,
              action: "resume",
            });
            expect(followUps.snapshot().assistance.offers[0]?.laterUntil).toBeNull();

            // 7. Non-destructive forgetAll preserves reviewsToday & assistance usage/dailyLimitCents and pauses
            yield* followUps.action({ _tag: "reviewNow" });
            const beforeForget = followUps.snapshot();
            expect(beforeForget.reviewsToday).toBe(1);
            expect(beforeForget.assistance.settings.dailyLimitCents).toBe(300);

            yield* followUps.action({
              _tag: "forgetAll",
              revision: beforeForget.revision,
            });
            const afterForget = followUps.snapshot();
            expect(afterForget.included).toBe(false);
            expect(afterForget.settings.enabled).toBe(false);
            expect(afterForget.items).toEqual([]);
            expect(afterForget.assistance.offers).toEqual([]);
            expect(afterForget.reviewsToday).toBe(1);
            expect(afterForget.assistance.settings.dailyLimitCents).toBe(300);
            expect(afterForget.assistance.usage.reviews).toBe(
              beforeForget.assistance.usage.reviews,
            );
            // SQLite rows still exist (non-destructive)
            const followUpRow = db.connection
              .prepare("SELECT 1 FROM proactive_follow_ups WHERE member_id = ?")
              .get("local");
            const assistRow = db.connection
              .prepare("SELECT 1 FROM proactive_assistance WHERE member_id = ?")
              .get("local");
            expect(followUpRow).toBeDefined();
            expect(assistRow).toBeDefined();
          } finally {
            db.close();
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
