import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { makeBotAgentExtras, type ApiReferenceClient } from "./BotAgentExtras.ts";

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
});
