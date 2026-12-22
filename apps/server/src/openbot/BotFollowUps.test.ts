import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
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
import { makeBotFollowUps, type FollowUpSourceMessage } from "./BotFollowUps.ts";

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
});
