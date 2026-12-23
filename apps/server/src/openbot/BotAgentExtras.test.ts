import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerSettingsService } from "../serverSettings.ts";
import { makeBotAgentExtras, type ApiReferenceClient } from "./BotAgentExtras.ts";

const readEnvGeminiApiKey = () => process.env.GEMINI_API_KEY;
const writeEnvGeminiApiKey = (value: string | undefined) => {
  if (value === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = value;
  }
};

describe("BotAgentExtras", () => {
  it.effect(
    "persists background compaction, prompt suggestions, voice audio spokenReplies/readRepliesAloud sync, and API reference preferences",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-extras-" });
          const emittedEvents: unknown[] = [];

          const extras = yield* makeBotAgentExtras({
            stateDir,
            listModels: () => [
              { provider: "codex", hearsAudio: true },
              { provider: "claude", hearsAudio: false },
            ],
            emitAgentEvent: (event) => {
              emittedEvents.push(event);
            },
          });

          try {
            const initial = extras.snapshot();
            expect(initial.backgroundCompaction.enabled).toBe(false);
            expect(initial.promptSuggestions.enabled).toBe(true);
            expect(initial.voiceAudio.available).toEqual(["codex"]);
            expect(initial.voiceAudio.enabled).toEqual([]);
            expect(initial.voiceAudio.spokenReplies).toBe(false);
            expect(initial.voiceAudio.readRepliesAloud).toBe(false);
            expect(initial.geminiLive.configured).toBe(false);
            expect(initial.apiReference.enabled).toBe(true);

            yield* extras.action({ _tag: "setBackgroundCompaction", enabled: true });
            expect(extras.snapshot().backgroundCompaction.enabled).toBe(true);

            yield* extras.action({ _tag: "setPromptSuggestions", enabled: false });
            expect(extras.snapshot().promptSuggestions.enabled).toBe(false);
            expect(extras.promptSuggestions.enabled()).toBe(false);

            yield* extras.action({ _tag: "setPromptSuggestions", enabled: true });
            expect(
              extras.promptSuggestions.offer("thread-1", {
                agentId: "bot-alpha",
                publicThreadId: "thread-1",
                turnId: "turn-1",
              }),
            ).toBe(true);
            extras.promptSuggestions.received("thread-1", "turn-1", "Check the deploy status");
            expect(emittedEvents).toHaveLength(1);

            // Turning spokenReplies from off -> on automatically enables readRepliesAloud (OpenBot v0.91.1).
            yield* extras.action({
              _tag: "setVoiceAudio",
              provider: "codex",
              enabled: true,
              spokenReplies: true,
            });
            const afterSpokenOn = extras.snapshot().voiceAudio;
            expect(afterSpokenOn.enabled).toEqual(["codex"]);
            expect(afterSpokenOn.spokenReplies).toBe(true);
            expect(afterSpokenOn.readRepliesAloud).toBe(true);

            // Turning readRepliesAloud off while keeping spokenReplies on must stick.
            yield* extras.action({
              _tag: "setVoiceAudio",
              readRepliesAloud: false,
            });
            expect(extras.snapshot().voiceAudio.readRepliesAloud).toBe(false);
            expect(extras.snapshot().voiceAudio.spokenReplies).toBe(true);

            // Re-saving with spokenReplies still on must not re-enable readRepliesAloud.
            yield* extras.action({
              _tag: "setVoiceAudio",
              spokenReplies: true,
            });
            expect(extras.snapshot().voiceAudio.readRepliesAloud).toBe(false);

            // Speech markdown helper strips formatting for TTS.
            expect(extras.speechTextFromMarkdown("**Hello** _world_")).toContain("Hello");

            // API reference toggle persists and gates automatic lookup.
            yield* extras.action({ _tag: "setApiReference", enabled: false });
            expect(extras.snapshot().apiReference.enabled).toBe(false);

            const fakeClient = { provider: "claude" } as unknown as ApiReferenceClient;
            const skipped = yield* extras.lookupApiReference(
              fakeClient,
              "Write TypeScript code for Telegram Bot API 9.0 sendMessage parameters",
            );
            expect(skipped).toBeNull();

            yield* extras.action({ _tag: "setApiReference", enabled: true });
            const formatted = extras.formatReferenceBlock({
              url: "https://core.telegram.org/bots/api",
              text: "sendMessage parameters",
            });
            expect(formatted).toContain("<openbot_api_reference>");
            expect(formatted).toContain("sendMessage parameters");
          } finally {
            yield* extras.close();
          }

          // Reload from disk to confirm preferences persisted.
          const reloaded = yield* makeBotAgentExtras({
            stateDir,
            listModels: () => [{ provider: "codex", hearsAudio: true }],
          });
          try {
            const snap = reloaded.snapshot();
            expect(snap.backgroundCompaction.enabled).toBe(true);
            expect(snap.promptSuggestions.enabled).toBe(true);
            expect(snap.voiceAudio.enabled).toEqual(["codex"]);
            expect(snap.voiceAudio.spokenReplies).toBe(true);
            expect(snap.voiceAudio.readRepliesAloud).toBe(false);
            expect(snap.apiReference.enabled).toBe(true);
          } finally {
            yield* reloaded.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("manages Gemini Live Voice sessions, setup config, and screenAsk relay", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-gemini-" });
        const screenPrompts: string[] = [];

        const extras = yield* makeBotAgentExtras({
          stateDir,
          geminiLiveHooks: {
            agent: (agentId) =>
              ({
                id: agentId,
                name: "Nova",
              }) as unknown as ReturnType<
                NonNullable<Parameters<typeof makeBotAgentExtras>[0]["geminiLiveHooks"]>["agent"]
              >,
            apiKey: () => "test-gemini-key",
            send: () => Effect.succeed("delivery-1"),
            reply: () => ({ success: true, text: "All systems nominal." }),
            emit: () => {},
            redact: (text) => text,
            fetch: async () =>
              new Response(JSON.stringify({ name: "auth_tokens/ephemeral-token-123" }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
          },
          onScreenAsk: (req) =>
            Effect.sync(() => {
              screenPrompts.push(`${req.agentId}:${req.prompt}`);
              return { accepted: true, deliveryId: "screen-delivery-1" };
            }),
        });

        try {
          expect(extras.snapshot().geminiLive.configured).toBe(true);
          const setup = extras.geminiLiveSetup("Nova");
          expect(setup.model).toContain("gemini");
          expect(setup.tools[0]?.functionDeclarations[0]?.name).toBe("ask_agent");

          const started = yield* extras.action({
            _tag: "geminiLiveSessionStart",
            agentId: "bot-nova",
          });
          expect(started._tag).toBe("geminiLiveSession");
          if (started._tag !== "geminiLiveSession") return;

          expect(started.session.token).toBe("auth_tokens/ephemeral-token-123");
          expect(started.snapshot.geminiLive.activeSessionId).toBe(started.session.sessionId);
          expect(started.snapshot.geminiLive.activeAgentId).toBe("bot-nova");

          const stopped = yield* extras.action({
            _tag: "geminiLiveSessionStop",
            sessionId: started.session.sessionId,
          });
          expect(stopped._tag).toBe("snapshot");
          if (stopped._tag === "snapshot") {
            expect(stopped.snapshot.geminiLive.activeSessionId).toBeNull();
            expect(stopped.snapshot.geminiLive.activeAgentId).toBeNull();
          }

          const asked = yield* extras.action({
            _tag: "screenAsk",
            agentId: "bot-nova",
            prompt: "Explain the error in this dialog",
            windowTitle: "Terminal",
          });
          expect(asked).toEqual({
            _tag: "screenAsk",
            accepted: true,
            agentId: "bot-nova",
            prompt: "Explain the error in this dialog",
            deliveryId: "screen-delivery-1",
          });
          expect(screenPrompts).toEqual(["bot-nova:Explain the error in this dialog"]);
        } finally {
          yield* extras.close();
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists encrypted Gemini Live API key, falls back to GEMINI_API_KEY, and wires default hooks via bindHooks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-gemini-key-" });
          const previousEnvKey = readEnvGeminiApiKey();
          writeEnvGeminiApiKey(undefined);

          const seenAuthHeaders: string[] = [];
          const geminiEvents: unknown[] = [];
          const dispatchedPrompts: string[] = [];
          const screenAsks: string[] = [];
          let changeCount = 0;

          try {
            const extras = yield* makeBotAgentExtras({
              stateDir,
              changed: () => {
                changeCount += 1;
              },
              geminiLiveFetch: async (_url, init) => {
                const headers = new Headers(init.headers);
                seenAuthHeaders.push(headers.get("x-goog-api-key") ?? "");
                return new Response(JSON.stringify({ name: "auth_tokens/live-ephemeral-1" }), {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                });
              },
            });

            try {
              expect(extras.snapshot().geminiLive.configured).toBe(false);
              expect(extras.snapshot().geminiLive.keyPreview).toBeNull();
              expect(extras.snapshot().geminiLive.keySource).toBe("none");

              // Empty/whitespace key is refused.
              const emptyResult = yield* extras
                .action({ _tag: "setGeminiLiveKey", apiKey: "   " })
                .pipe(Effect.exit);
              expect(emptyResult._tag).toBe("Failure");

              const rawKey = "AIzaSySecretGeminiLiveKey123456789";
              const saved = yield* extras.action({ _tag: "setGeminiLiveKey", apiKey: rawKey });
              expect(saved._tag).toBe("snapshot");
              const snap = extras.snapshot();
              expect(snap.geminiLive.configured).toBe(true);
              expect(snap.geminiLive.keySource).toBe("stored");
              expect(snap.geminiLive.keyPreview).toBe("AIza••••6789");
              expect(JSON.stringify(snap)).not.toContain(rawKey);

              // Secret file is encrypted and restricted to 0o600.
              const secretFile = path.join(stateDir, "openbot-gemini-live-key.v1.json");
              const fileContent = yield* fs.readFileString(secretFile);
              expect(fileContent).not.toContain(rawKey);
              const stat = yield* fs.stat(secretFile);
              expect(stat.mode & 0o777).toBe(0o600);

              // bindHooks wires resolveAgent, sendToAgent, onScreenAsk, listVoiceModels, and events.
              const changesBeforeBind = changeCount;
              extras.bindHooks({
                resolveAgent: (agentId) =>
                  agentId === "bot-aria" ? { id: "bot-aria", name: "Aria" } : null,
                sendToAgent: (input) =>
                  Effect.sync(() => {
                    dispatchedPrompts.push(`${input.agentId}:${input.request}`);
                    return {
                      deliveryId: "deliv-42",
                      reply: { success: true, text: "Deploy is green." },
                    };
                  }),
                onScreenAsk: (req) =>
                  Effect.sync(() => {
                    screenAsks.push(`${req.agentId}:${req.prompt}`);
                    return { accepted: true, deliveryId: "bound-screen-1" };
                  }),
                listVoiceModels: () => [
                  { provider: "codex", hearsAudio: true },
                  { provider: "antigravity", hearsAudio: true },
                ],
                onGeminiLiveEvent: (event) => {
                  geminiEvents.push(event);
                },
              });
              expect(changeCount).toBeGreaterThan(changesBeforeBind);
              expect(extras.snapshot().voiceAudio.available).toEqual(["codex", "antigravity"]);

              // Default geminiLiveHooks use persisted key + bound hooks.
              const started = yield* extras.action({
                _tag: "geminiLiveSessionStart",
                agentId: "bot-aria",
              });
              expect(started._tag).toBe("geminiLiveSession");
              expect(seenAuthHeaders).toEqual([rawKey]);
              if (started._tag === "geminiLiveSession") {
                yield* extras.action({
                  _tag: "geminiLiveAsk",
                  sessionId: started.session.sessionId,
                  callId: "call-1",
                  request: "How is the deploy?",
                });
                expect(dispatchedPrompts).toEqual(["bot-aria:How is the deploy?"]);
                expect(geminiEvents).toContainEqual(
                  expect.objectContaining({
                    type: "answer",
                    sessionId: started.session.sessionId,
                    callId: "call-1",
                    success: true,
                    text: "Deploy is green.",
                  }),
                );
              }

              // Bound onScreenAsk handles screenAsk action.
              const screen = yield* extras.action({
                _tag: "screenAsk",
                agentId: "bot-aria",
                prompt: "What is on screen?",
              });
              expect(screen).toEqual({
                _tag: "screenAsk",
                accepted: true,
                agentId: "bot-aria",
                prompt: "What is on screen?",
                deliveryId: "bound-screen-1",
              });
              expect(screenAsks).toEqual(["bot-aria:What is on screen?"]);
            } finally {
              yield* extras.close();
            }

            // Reload from disk to confirm key persists across restarts.
            const reloaded = yield* makeBotAgentExtras({ stateDir });
            try {
              expect(reloaded.snapshot().geminiLive.configured).toBe(true);
              expect(reloaded.snapshot().geminiLive.keySource).toBe("stored");
              expect(reloaded.snapshot().geminiLive.keyPreview).toBe("AIza••••6789");

              // Clear stored key.
              yield* reloaded.action({ _tag: "clearGeminiLiveKey" });
              expect(reloaded.snapshot().geminiLive.configured).toBe(false);
              expect(reloaded.snapshot().geminiLive.keyPreview).toBeNull();
              expect(reloaded.snapshot().geminiLive.keySource).toBe("none");

              // Fallback to process.env.GEMINI_API_KEY when no stored key is set.
              writeEnvGeminiApiKey("AIzaEnvFallbackKey9999");
              expect(reloaded.snapshot().geminiLive.configured).toBe(true);
              expect(reloaded.snapshot().geminiLive.keySource).toBe("env");
              expect(reloaded.snapshot().geminiLive.keyPreview).toBe("AIza••••9999");
            } finally {
              yield* reloaded.close();
            }
          } finally {
            writeEnvGeminiApiKey(previousEnvKey);
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "exposes spoken reply prefix, compaction/suggestion flags, and non-failing automatic API reference lookup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-helpers-" });
          const extras = yield* makeBotAgentExtras({ stateDir });

          try {
            expect(extras.getSpokenReplyPromptPrefix()).toBeNull();
            expect(extras.isBackgroundCompactionEnabled()).toBe(false);
            expect(extras.isPromptSuggestionsEnabled()).toBe(true);

            yield* extras.action({ _tag: "setVoiceAudio", spokenReplies: true });
            const prefix = extras.getSpokenReplyPromptPrefix();
            expect(prefix).not.toBeNull();
            expect(prefix).toContain("<openbot_spoken_reply_style>");

            yield* extras.action({ _tag: "setBackgroundCompaction", enabled: true });
            yield* extras.action({ _tag: "setPromptSuggestions", enabled: false });
            expect(extras.isBackgroundCompactionEnabled()).toBe(true);
            expect(extras.isPromptSuggestionsEnabled()).toBe(false);

            // Non-SDK prompt returns null without calling fetcher.
            let fetchCalls = 0;
            const nonSdk = yield* extras.lookupAutomaticApiReference(
              "Summarize this PR",
              async () => {
                fetchCalls += 1;
                return new Response("", { status: 500 });
              },
            );
            expect(nonSdk).toBeNull();
            expect(fetchCalls).toBe(0);

            // Matching Telegram Bot API prompt returns formatted reference block.
            const telegramHtml = [
              "<html><body><p><strong>Bot API 9.0</strong></p>",
              "<h4><a class='anchor' name='sendmessage'></a>sendMessage</h4>",
              "<p>Use this method to send text messages. Parameters: chat_id, text, business_connection_id, direct_messages_topic_id.</p>",
              "</body></html>",
            ].join("\n");
            const found = yield* extras.lookupAutomaticApiReference(
              "Write TypeScript code for Telegram Bot API 9.0 sendMessage parameters including direct_messages_topic_id",
              async () => new Response(telegramHtml, { status: 200 }),
            );
            expect(found).not.toBeNull();
            expect(found).toContain("<openbot_api_reference>");
            expect(found).toContain("direct_messages_topic_id");

            // Fetcher failures never fail the turn.
            const failedLookup = yield* extras.lookupAutomaticApiReference(
              "Write TypeScript code for Telegram Bot API 9.0 sendMessage parameters",
              async () => {
                throw new Error("network down");
              },
            );
            expect(failedLookup).toBeNull();

            // Disabling API reference skips lookup completely.
            yield* extras.action({ _tag: "setApiReference", enabled: false });
            let skippedCalls = 0;
            const skipped = yield* extras.lookupAutomaticApiReference(
              "Write TypeScript code for Telegram Bot API 9.0 sendMessage parameters",
              async () => {
                skippedCalls += 1;
                return new Response(telegramHtml, { status: 200 });
              },
            );
            expect(skipped).toBeNull();
            expect(skippedCalls).toBe(0);
          } finally {
            yield* extras.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "syncs backgroundCompaction and promptSuggestions bidirectionally with ServerSettingsService",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const settingsService = yield* ServerSettingsService;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sync-" });
          let changeCount = 0;
          let onSettingsSynced: Deferred.Deferred<void> | null = null;

          const extras = yield* makeBotAgentExtras({
            stateDir,
            changed: () => {
              changeCount += 1;
              if (onSettingsSynced !== null) {
                Deferred.doneUnsafe(onSettingsSynced, Effect.void);
              }
            },
          });

          try {
            const initialServer = yield* settingsService.getSettings;
            expect(extras.snapshot().backgroundCompaction.enabled).toBe(
              initialServer.backgroundCompactionEnabled,
            );
            expect(extras.snapshot().promptSuggestions.enabled).toBe(
              initialServer.promptSuggestionsEnabled,
            );

            // Toggling via BotAgentExtras writes through to ServerSettingsService.
            yield* extras.action({ _tag: "setBackgroundCompaction", enabled: true });
            yield* extras.action({ _tag: "setPromptSuggestions", enabled: false });
            const afterExtras = yield* settingsService.getSettings;
            expect(afterExtras.backgroundCompactionEnabled).toBe(true);
            expect(afterExtras.promptSuggestionsEnabled).toBe(false);
            expect(extras.isBackgroundCompactionEnabled()).toBe(true);
            expect(extras.isPromptSuggestionsEnabled()).toBe(false);

            // Updating ServerSettingsService directly (e.g. from Settings -> Labs/Chat) syncs back.
            const changesBefore = changeCount;
            onSettingsSynced = yield* Deferred.make<void>();
            yield* settingsService.updateSettings({
              backgroundCompactionEnabled: false,
              promptSuggestionsEnabled: true,
            });
            yield* Deferred.await(onSettingsSynced);
            expect(extras.snapshot().backgroundCompaction.enabled).toBe(false);
            expect(extras.snapshot().promptSuggestions.enabled).toBe(true);
            expect(changeCount).toBeGreaterThan(changesBefore);
          } finally {
            yield* extras.close();
          }
        }),
      ).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServerSettingsService.layerTest()))),
  );

  it.effect(
    "enforces 0o600 permissions on local fallback key and secret envelope when ServerSecretStore is absent",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-key-mode-" });
          const extras = yield* makeBotAgentExtras({ stateDir });
          try {
            yield* extras.action({ _tag: "setGeminiLiveKey", apiKey: "AIzaSyTestHardenedKey1234" });
            const keyFile = path.join(stateDir, "openbot-gemini-live.key");
            const secretFile = path.join(stateDir, "openbot-gemini-live-key.v1.json");
            const keyStat = yield* fs.stat(keyFile);
            const secretStat = yield* fs.stat(secretFile);
            expect(keyStat.mode & 0o777).toBe(0o600);
            expect(secretStat.mode & 0o777).toBe(0o600);
          } finally {
            yield* extras.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "isolates Gemini Live sessions and recent tool results per ChannelViewer and rejects cross-member ask/stop",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-viewer-iso-" });
          const alice = { id: "member-alice", name: "Alice", admin: false };
          const bob = { id: "member-bob", name: "Bob", admin: false };
          let tokenSeq = 0;

          const extras = yield* makeBotAgentExtras({
            stateDir,
            geminiLiveFetch: async () => {
              tokenSeq += 1;
              return new Response(JSON.stringify({ name: `auth_tokens/tok-${tokenSeq}` }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              });
            },
          });

          try {
            yield* extras.action({ _tag: "setGeminiLiveKey", apiKey: "AIzaSyViewerScopeKey1234" });
            // Non-admin viewers must NOT see keyPreview; admin viewers see redacted preview.
            expect(extras.snapshot(alice).geminiLive.keyPreview).toBeNull();
            expect(
              extras.snapshot({ id: "admin-1", name: "Admin", admin: true }).geminiLive.keyPreview,
            ).toBeTruthy();
            // Saved Gemini API key is registered for secret redaction.
            const { redactSecrets } = yield* Effect.promise(
              () => import("@t3tools/openbot-vendor"),
            );
            expect(redactSecrets("leak AIzaSyViewerScopeKey1234 end")).not.toContain(
              "AIzaSyViewerScopeKey1234",
            );
            extras.bindHooks({
              resolveAgent: (agentId) => ({ id: agentId, name: agentId }),
              sendToAgent: (input) =>
                Effect.succeed({
                  deliveryId: `deliv-${input.sender?.id ?? "none"}-${input.request}`,
                  reply: {
                    success: true,
                    text: `Private answer for ${input.sender?.name ?? "anon"}`,
                  },
                }),
            });

            const aliceStart = yield* extras.action(
              { _tag: "geminiLiveSessionStart", agentId: "bot-a" },
              alice,
            );
            const bobStart = yield* extras.action(
              { _tag: "geminiLiveSessionStart", agentId: "bot-b" },
              bob,
            );
            expect(aliceStart._tag).toBe("geminiLiveSession");
            expect(bobStart._tag).toBe("geminiLiveSession");
            if (aliceStart._tag !== "geminiLiveSession" || bobStart._tag !== "geminiLiveSession") {
              return;
            }

            // Starting Bob's session does NOT terminate Alice's session.
            expect(extras.snapshot(alice).geminiLive.activeSessionId).toBe(
              aliceStart.session.sessionId,
            );
            expect(extras.snapshot(bob).geminiLive.activeSessionId).toBe(
              bobStart.session.sessionId,
            );

            // Bob cannot ask or stop Alice's session.
            const crossAsk = yield* extras
              .action(
                {
                  _tag: "geminiLiveAsk",
                  sessionId: aliceStart.session.sessionId,
                  callId: "cross-1",
                  request: "Steal secret",
                },
                bob,
              )
              .pipe(Effect.exit);
            expect(crossAsk._tag).toBe("Failure");

            yield* extras.action(
              { _tag: "geminiLiveSessionStop", sessionId: aliceStart.session.sessionId },
              bob,
            );
            expect(extras.snapshot(alice).geminiLive.activeSessionId).toBe(
              aliceStart.session.sessionId,
            );

            // Alice's tool answers are visible only to Alice, never to Bob.
            yield* extras.action(
              {
                _tag: "geminiLiveAsk",
                sessionId: aliceStart.session.sessionId,
                callId: "call-alice",
                request: "Status?",
              },
              alice,
            );
            expect(extras.snapshot(alice).geminiLive.recentToolResults).toHaveLength(1);
            expect(extras.snapshot(alice).geminiLive.recentToolResults?.[0]?.result).toContain(
              "Private answer for Alice",
            );
            expect(extras.snapshot(bob).geminiLive.recentToolResults).toEqual([]);
          } finally {
            yield* extras.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces Codex web_search === 'live', gates voice audio models, and fails cleanly on unbound screenAsk",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-codex-ws-" });
          const codexHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-home-" });

          const extras = yield* makeBotAgentExtras({
            stateDir,
            listModels: () => [
              { provider: "codex", hearsAudio: true },
              { provider: "claude", hearsAudio: false },
            ],
          });

          try {
            // Unbound screenAsk fails explicitly instead of silently returning accepted: true.
            const unbound = yield* extras
              .action({ _tag: "screenAsk", agentId: "bot-a", prompt: "Inspect screen" })
              .pipe(Effect.exit);
            expect(unbound._tag).toBe("Failure");

            // voiceAudioControl.gate disables hearsAudio until provider is enabled.
            expect(extras.voiceAudioModels()).toEqual([
              { provider: "codex", hearsAudio: false },
              { provider: "claude", hearsAudio: false },
            ]);
            yield* extras.action({ _tag: "setVoiceAudio", provider: "codex", enabled: true });
            expect(extras.voiceAudioModels()).toEqual([
              { provider: "codex", hearsAudio: true },
              { provider: "claude", hearsAudio: false },
            ]);

            const telegramHtml = [
              "<html><body><p><strong>Bot API 9.0</strong></p>",
              "<h4><a class='anchor' name='sendmessage'></a>sendMessage</h4>",
              "<p>Parameters: chat_id, text, direct_messages_topic_id.</p>",
              "</body></html>",
            ].join("\n");
            const fetcher = async () => new Response(telegramHtml, { status: 200 });
            const prompt =
              "Write TypeScript code for Telegram Bot API 9.0 sendMessage parameters including direct_messages_topic_id";

            // Codex without web_search === "live" skips automatic API reference.
            expect(
              yield* extras.lookupAutomaticApiReference(prompt, fetcher, {
                provider: "codex",
                codexWebSearch: "cached",
              }),
            ).toBeNull();

            // Codex with web_search === "live" allows lookup.
            const liveRef = yield* extras.lookupAutomaticApiReference(prompt, fetcher, {
              provider: "codex",
              codexWebSearch: "live",
            });
            expect(liveRef).toContain("<openbot_api_reference>");

            // Reading web_search from codex config.toml honors "live" vs other values.
            yield* fs.writeFileString(
              path.join(codexHome, "config.toml"),
              'web_search = "disabled"\n',
            );
            expect(
              yield* extras.lookupAutomaticApiReference(prompt, fetcher, {
                provider: "codex",
                codexHomePath: codexHome,
              }),
            ).toBeNull();
            yield* fs.writeFileString(path.join(codexHome, "config.toml"), 'web_search = "live"\n');
            expect(
              yield* extras.lookupAutomaticApiReference(prompt, fetcher, {
                provider: "codex",
                codexHomePath: codexHome,
              }),
            ).toContain("<openbot_api_reference>");
          } finally {
            yield* extras.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enumerates and removes OpenBot-managed runtimes while respecting inUse and clears logs/caches categories",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-storage-" });

          const sunshineDir = path.join(stateDir, "remote-desktop-runtime");
          const cuaDir = path.join(stateDir, "cua-driver");
          const onePassDir = path.join(stateDir, "openbot-tools", "1password");
          const protonDir = path.join(stateDir, "openbot-tools", "protonpass");
          const voiceDir = path.join(stateDir, "models", "whisper");
          const logsDir = path.join(stateDir, "logs");
          const cacheDir = path.join(stateDir, "caches");

          for (const dir of [
            sunshineDir,
            cuaDir,
            onePassDir,
            protonDir,
            voiceDir,
            logsDir,
            cacheDir,
          ]) {
            yield* fs.makeDirectory(dir, { recursive: true });
          }

          yield* fs.writeFileString(path.join(sunshineDir, "sunshine.bin"), "x".repeat(400));
          yield* fs.writeFileString(path.join(cuaDir, "cua-driver"), "y".repeat(300));
          yield* fs.writeFileString(path.join(onePassDir, "op"), "z".repeat(200));
          yield* fs.writeFileString(path.join(protonDir, "pass-cli"), "w".repeat(150));
          yield* fs.writeFileString(path.join(voiceDir, "ggml-base.bin"), "v".repeat(500));
          yield* fs.writeFileString(path.join(logsDir, "server.log"), "line1\n");
          yield* fs.writeFileString(path.join(logsDir, "server.log.1"), "line0\n");
          yield* fs.writeFileString(path.join(logsDir, "keep.txt"), "keep-me");
          yield* fs.makeDirectory(path.join(cacheDir, "nested"), { recursive: true });
          yield* fs.writeFileString(path.join(cacheDir, "nested", "blob.bin"), "c".repeat(120));

          const extras = yield* makeBotAgentExtras({
            stateDir,
            isRuntimeInUse: (kind) => kind === "cua-driver",
          });

          try {
            const inspected = yield* extras.action({ _tag: "storageGetRemovableRuntimes" });
            expect(inspected._tag).toBe("removableRuntimes");
            if (inspected._tag !== "removableRuntimes") return;
            expect(inspected.runtimes.runtimes.map((entry) => entry.id)).toEqual([
              "sunshine-moonlight",
              "cua-driver",
              "1password-cli",
              "proton-pass-cli",
              "voice-models",
            ]);
            // cua-driver is marked inUse, so it is excluded from removable providers & bytes.
            expect(inspected.runtimes.providers).toEqual([
              "sunshine-moonlight",
              "1password-cli",
              "proton-pass-cli",
              "voice-models",
            ]);
            expect(inspected.runtimes.bytes).toBe(400 + 200 + 150 + 500);

            // Non-admin viewer cannot mutate storage.
            const nonAdmin = { id: "member-1", name: "Guest", admin: false };
            const deniedRuntimeRemove = yield* extras
              .action({ _tag: "storageRemoveRemovableRuntimes" }, nonAdmin)
              .pipe(Effect.flip);
            expect(deniedRuntimeRemove.reason).toBe("refused");
            const deniedClear = yield* extras
              .action({ _tag: "storageClear", category: "logs" }, nonAdmin)
              .pipe(Effect.flip);
            expect(deniedClear.reason).toBe("refused");

            // Selective removal removes only the requested managed runtimes.
            const afterSelective = yield* extras.action({
              _tag: "storageRemoveRemovableRuntimes",
              runtimeIds: ["1password-cli", "voice-models"],
            });
            expect(afterSelective._tag).toBe("removableRuntimes");
            if (afterSelective._tag !== "removableRuntimes") return;
            expect(afterSelective.runtimes.providers).toEqual([
              "sunshine-moonlight",
              "proton-pass-cli",
            ]);
            expect(afterSelective.runtimes.bytes).toBe(400 + 150);

            // Full removal removes remaining removable runtimes but leaves in-use cua-driver intact.
            const afterAll = yield* extras.action({ _tag: "storageRemoveRemovableRuntimes" });
            expect(afterAll._tag).toBe("removableRuntimes");
            if (afterAll._tag !== "removableRuntimes") return;
            expect(afterAll.runtimes.providers).toEqual([]);
            expect(afterAll.runtimes.bytes).toBe(0);
            expect(afterAll.runtimes.runtimes).toEqual([
              { id: "cua-driver", label: "CUA Driver", bytes: 300, inUse: true },
            ]);
            expect(yield* fs.exists(path.join(cuaDir, "cua-driver"))).toBe(true);

            // Clearing logs removes *.log and *.log.<n> only, preserving non-log files.
            const clearedLogs = yield* extras.action({
              _tag: "storageClear",
              category: "logs",
            });
            expect(clearedLogs._tag).toBe("storageCleared");
            if (clearedLogs._tag !== "storageCleared") return;
            expect(clearedLogs.result.category).toBe("logs");
            expect(clearedLogs.result.removedEntries).toBe(2);
            expect(clearedLogs.result.freedBytes).toBe(12);
            expect(yield* fs.exists(path.join(logsDir, "server.log"))).toBe(false);
            expect(yield* fs.exists(path.join(logsDir, "server.log.1"))).toBe(false);
            expect(yield* fs.exists(path.join(logsDir, "keep.txt"))).toBe(true);

            // Clearing caches removes children inside cache roots.
            const clearedCaches = yield* extras.action({
              _tag: "storageClear",
              category: "caches",
            });
            expect(clearedCaches._tag).toBe("storageCleared");
            if (clearedCaches._tag !== "storageCleared") return;
            expect(clearedCaches.result.category).toBe("caches");
            expect(clearedCaches.result.removedEntries).toBe(1);
            expect(clearedCaches.result.freedBytes).toBe(120);
            expect(yield* fs.exists(path.join(cacheDir, "nested"))).toBe(false);
          } finally {
            yield* extras.close();
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
