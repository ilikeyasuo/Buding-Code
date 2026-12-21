import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotChannelError } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import {
  buildMeetInitScript,
  extractGoogleMeetCode,
  makeBotMeet,
  type BotMeetBrowserDriver,
  type BotMeetDriverCallbacks,
  type BotMeetJoinRequest,
} from "./BotMeet.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotMeet real browser driver, audio transcription, captions, and teardown", () => {
  it.effect(
    "drives joining -> waiting-admit -> joined -> ended lifecycle, transcribes PCM16 audio, observes captions/chat, switches model, and tears down browser cleanly on leave",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-" });

          const script = buildMeetInitScript({
            origin: "https://meet.google.com",
            pathname: "/abc-defg-hij",
            avatar: { label: "Scout", color: "#4f46e5" },
          });
          expect(script).toContain("openbotListener");
          expect(script).toContain("RTCPeerConnection");
          expect(script).toContain("captureStream");
          expect(script).toContain("OfflineAudioContext");

          expect(extractGoogleMeetCode("abc-defg-hij")).toBe("abc-defg-hij");
          expect(extractGoogleMeetCode("https://meet.google.com/xyz-uvwx-rst?pli=1")).toBe(
            "xyz-uvwx-rst",
          );

          const joinedReady = yield* Deferred.make<{
            readonly request: BotMeetJoinRequest;
            readonly callbacks: BotMeetDriverCallbacks;
          }>();
          let switchedCount = 0;
          let closedCount = 0;
          const transcribedCalls: Array<{ readonly bytes: number; readonly modelId: string }> = [];

          const fakeDriver: BotMeetBrowserDriver = {
            join: (request, callbacks) =>
              Effect.sync(() => {
                Deferred.doneUnsafe(joinedReady, Exit.succeed({ request, callbacks }));
                return {
                  switchModel: () =>
                    Effect.sync(() => {
                      switchedCount += 1;
                      return 0;
                    }),
                  close: () =>
                    Effect.sync(() => {
                      closedCount += 1;
                    }),
                };
              }),
          };

          const meet = yield* makeBotMeet(dir, () => {}, {
            driver: fakeDriver,
            transcribe: (pcm16, modelId) =>
              Effect.sync(() => {
                transcribedCalls.push({ bytes: pcm16.byteLength, modelId });
                return `Transcribed (${modelId}): We will ship tomorrow.`;
              }),
          });

          const joinRes = yield* meet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "https://meet.google.com/abc-defg-hij",
            guestName: "Scout Bot",
          });
          expect(joinRes._tag).toBe("call");
          if (joinRes._tag !== "call") return;
          const callId = joinRes.call.id;
          expect(joinRes.call.status).toBe("joining");

          const { request, callbacks } = yield* Deferred.await(joinedReady);
          expect(request.url).toBe("https://meet.google.com/abc-defg-hij");
          expect(request.guestName).toBe("Scout Bot");

          // Transition through waiting-admit -> joined
          yield* callbacks.onStatus("waiting-admit");
          const waitingCall = yield* meet.action({ _tag: "getCall", callId });
          expect(waitingCall._tag === "call" && waitingCall.call.status).toBe("waiting-admit");

          yield* callbacks.onStatus("joined");
          const activeCall = yield* meet.action({ _tag: "getCall", callId });
          expect(activeCall._tag === "call" && activeCall.call.status).toBe("joined");

          // Switch transcription model on live call -> invokes driver switchModel
          yield* meet.action({
            _tag: "setModelSettings",
            callId,
            modelId: "whisper-small",
          });
          expect(switchedCount).toBe(1);

          // Deliver 16kHz PCM16 audio chunk -> transcribed via whisper-small
          const fakePcm16 = new Uint8Array(3200);
          yield* callbacks.onAudioSegment({ pcm16: fakePcm16, speaker: "Alice" });
          expect(transcribedCalls).toEqual([{ bytes: 3200, modelId: "whisper-small" }]);

          // Deliver live caption and in-call chat as secondary signals (with deduplication)
          yield* callbacks.onTextEvent({
            speaker: "Bob",
            text: "Let's review PR #42",
            source: "caption",
          });
          yield* callbacks.onTextEvent({
            speaker: "Bob",
            text: "Let's review PR #42",
            source: "caption",
          });
          yield* callbacks.onTextEvent({
            speaker: "Carol",
            text: "Link pasted in chat",
            source: "chat",
          });

          const afterTranscript = yield* meet.action({ _tag: "getCall", callId });
          expect(afterTranscript._tag).toBe("call");
          if (afterTranscript._tag !== "call") return;
          expect(afterTranscript.call.transcript).toHaveLength(3);
          expect(afterTranscript.call.transcript[0]?.speaker).toBe("Alice");
          expect(afterTranscript.call.transcript[0]?.text).toBe(
            "Transcribed (whisper-small): We will ship tomorrow.",
          );
          expect(afterTranscript.call.transcript[1]?.speaker).toBe("Bob");
          expect(afterTranscript.call.transcript[2]?.speaker).toBe("Carol");

          // Leave tears down browser session cleanly
          const left = yield* meet.action({ _tag: "leave", callId });
          expect(left._tag === "call" && left.call.status).toBe("ended");
          expect(closedCount).toBe(1);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect("marks call failed when browser driver fails to join", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-fail-" });
        const failedSignal = yield* Deferred.make<void>();
        let changeCount = 0;

        const failingDriver: BotMeetBrowserDriver = {
          join: () =>
            Effect.fail(
              new OpenBotChannelError({
                reason: "failed",
                message: "Chromium binary not installed",
              }),
            ),
        };

        const meet = yield* makeBotMeet(
          dir,
          () => {
            changeCount += 1;
            if (changeCount >= 2) {
              Deferred.doneUnsafe(failedSignal, Exit.void);
            }
          },
          { driver: failingDriver },
        );

        const joined = yield* meet.action({
          _tag: "join",
          agentId: "bot-1",
          codeOrUrl: "abc-defg-hij",
        });
        expect(joined._tag).toBe("call");
        if (joined._tag !== "call") return;
        const callId = joined.call.id;

        yield* Deferred.await(failedSignal);
        const finalCall = yield* meet.action({ _tag: "getCall", callId });
        expect(finalCall._tag).toBe("call");
        if (finalCall._tag === "call") {
          expect(finalCall.call.status).toBe("failed");
          expect(finalCall.call.error).toContain("Chromium binary not installed");
        }
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("transcribes PCM audio after late bindTranscribe registration", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-bind-" });
        const ready = yield* Deferred.make<void>();
        let capturedCallbacks: BotMeetDriverCallbacks | null = null;
        const fakeDriver: BotMeetBrowserDriver = {
          join: (_request, callbacks) =>
            Effect.sync(() => {
              capturedCallbacks = callbacks;
              Deferred.doneUnsafe(ready, Exit.void);
              return { close: () => Effect.void };
            }),
        };

        const meet = yield* makeBotMeet(dir, () => {}, { driver: fakeDriver });
        meet.bindTranscribe((pcm16) =>
          Effect.succeed(`Late-bound speech (${pcm16.byteLength} bytes)`),
        );

        const joined = yield* meet.action({
          _tag: "join",
          agentId: "bot-1",
          codeOrUrl: "abc-defg-hij",
        });
        expect(joined._tag).toBe("call");
        if (joined._tag !== "call") return;
        const callId = joined.call.id;

        yield* Deferred.await(ready);
        yield* capturedCallbacks!.onAudioSegment({
          pcm16: new Uint8Array([1, 2, 3, 4]),
          speaker: "Dana",
        });
        const got = yield* meet.action({ _tag: "getCall", callId });
        expect(got._tag).toBe("call");
        if (got._tag === "call") {
          expect(got.call.transcript).toHaveLength(1);
          expect(got.call.transcript[0]?.speaker).toBe("Dana");
          expect(got.call.transcript[0]?.text).toBe("Late-bound speech (4 bytes)");
        }
      }),
    ).pipe(Effect.provide(testLayer)),
  );
});
