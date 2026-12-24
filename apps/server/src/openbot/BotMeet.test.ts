import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { unzipSync } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  addressedTo,
  buildMeetInitScript,
  cancelMeetRequest,
  changeMeetRequest,
  createGuardedPageEvaluator,
  extractGoogleMeetCode,
  findRetryInvite,
  isMeetRetryMessage,
  makeBotMeet,
  makeMeetFile,
  MEET_RETRY_WINDOW_MS,
  MEET_STATUS,
  meetAction,
  meetCode,
  meetCommand,
  meetingContext,
  mentionedInMeetChat,
  noteExcerpts,
  publicQuery,
  removedMeetCommand,
  reviseInOneBreath,
  sanitizeMeetGuestName,
  XLSX_MIME_TYPE,
  type BotMeetBrowserDriver,
  type BotMeetDriverCallbacks,
  type BotMeetJoinRequest,
  type BotMeetSummaryEvent,
  type MeetEntry,
  type MeetFile,
} from "./BotMeet.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotMeet lifecycle, security invariants, model wiring, assistant loop, notes & commands", () => {
  it.effect(
    "recovers persisted in-flight calls on boot so crashed calls never block future joins",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-recover-" });

          const staleState = {
            version: 1,
            defaultModelId: "whisper-base",
            serverModelName: null,
            availableModels: ["whisper-base", "whisper-small"],
            calls: [
              {
                id: "call-joining",
                agentId: "bot-1",
                threadId: "thread-1",
                code: "abc-defg-hij",
                url: "https://meet.google.com/abc-defg-hij?hl=en",
                guestName: "Scout",
                status: "joining",
                modelId: "whisper-base",
                transcript: [],
                joinedAt: "2026-01-01T00:00:00.000Z",
                endedAt: null,
                error: null,
              },
              {
                id: "call-waiting",
                agentId: "bot-2",
                threadId: null,
                code: "bcd-efgh-ijk",
                url: "https://meet.google.com/bcd-efgh-ijk?hl=en",
                guestName: "Scout",
                status: "waiting-admit",
                modelId: "whisper-base",
                transcript: [],
                joinedAt: "2026-01-01T00:01:00.000Z",
                endedAt: null,
                error: null,
              },
              {
                id: "call-joined",
                agentId: "bot-3",
                threadId: null,
                code: "cde-fghi-jkl",
                url: "https://meet.google.com/cde-fghi-jkl?hl=en",
                guestName: "Scout",
                status: "joined",
                modelId: "whisper-base",
                transcript: [],
                joinedAt: "2026-01-01T00:02:00.000Z",
                endedAt: null,
                error: null,
              },
            ],
          };
          yield* fs.writeFileString(
            path.join(dir, "openbot-meet.json"),
            JSON.stringify(staleState),
          );

          const meet = yield* makeBotMeet(dir, () => {}, {
            enableBrowserLaunch: false,
            now: () => Date.parse("2026-01-01T01:00:00.000Z"),
          });

          const listed = yield* meet.action({ _tag: "listCalls", includeEnded: true });
          expect(listed._tag).toBe("calls");
          if (listed._tag !== "calls") return;
          expect(listed.calls).toHaveLength(3);
          for (const call of listed.calls) {
            expect(call.status).toBe("ended");
            expect(call.endedAt).toBe("2026-01-01T01:00:00.000Z");
            expect(call.error).toBe(MEET_STATUS.interrupted);
          }

          // New join must succeed now that crashed calls were recovered
          const joined = yield* meet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "xyz-uvwx-rst",
          });
          expect(joined._tag).toBe("call");
          if (joined._tag === "call") {
            expect(joined.call.status).toBe("joining");
            expect(joined.call.url).toBe("https://meet.google.com/xyz-uvwx-rst?hl=en");
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "enforces ?hl=en, global 1-call cap, guestName sanitization, waiting-admit->joined transition, caption dedup, avatar resolver, and rejects setModelSettings on ended calls",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-core-" });

          const script = buildMeetInitScript({
            origin: "https://meet.google.com",
            pathname: "/abc-defg-hij",
            avatar: { label: "Scout", seed: "bot-1", hue: 215 },
          });
          expect(script).toContain("openbotListener");
          expect(script).toContain("RTCPeerConnection");
          expect(script).toContain("captureStream");
          expect(script).toContain("OfflineAudioContext");
          expect(script).toContain("pendingSpeech");
          expect(script).toContain("pendingChat");
          expect(script).toContain("silent:");
          expect(script).toContain("avatarVisible:");
          expect(script).toContain("drawBloub");
          expect(script).not.toContain("readCaptions");

          expect(extractGoogleMeetCode("abc-defg-hij")).toBe("abc-defg-hij");
          expect(extractGoogleMeetCode("https://meet.google.com/xyz-uvwx-rst?pli=1")).toBe(
            "xyz-uvwx-rst",
          );
          expect(sanitizeMeetGuestName("  Scout\u0000\nBot  ")).toBe("Scout  Bot");
          expect(sanitizeMeetGuestName("A".repeat(90)).length).toBe(60);
          expect(sanitizeMeetGuestName("   ")).toBe("OpenBot");

          const joinedReady = yield* Deferred.make<{
            readonly request: BotMeetJoinRequest;
            readonly callbacks: BotMeetDriverCallbacks;
          }>();
          let closedCount = 0;

          const fakeDriver: BotMeetBrowserDriver = {
            join: (request, callbacks) =>
              Effect.sync(() => {
                Deferred.doneUnsafe(joinedReady, Exit.succeed({ request, callbacks }));
                return {
                  switchModel: () => Effect.succeed(0),
                  close: () =>
                    Effect.sync(() => {
                      closedCount += 1;
                    }),
                };
              }),
          };

          const meet = yield* makeBotMeet(dir, () => {}, {
            driver: fakeDriver,
            resolveAvatar: (agentId) => ({
              label: `Avatar-${agentId}`,
              seed: `${agentId}:seed`,
              hue: 280,
            }),
            transcribe: (_pcm16, modelId) => Effect.succeed(`Spoken via ${modelId}`),
          });

          const joinRes = yield* meet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "https://meet.google.com/abc-defg-hij",
            guestName: `Scout\u0007\n${"x".repeat(80)}`,
          });
          expect(joinRes._tag).toBe("call");
          if (joinRes._tag !== "call") return;
          const callId = joinRes.call.id;
          expect(joinRes.call.url).toBe("https://meet.google.com/abc-defg-hij?hl=en");
          expect(joinRes.call.guestName.length).toBeLessThanOrEqual(60);
          expect(joinRes.call.guestName).not.toContain("\u0007");
          expect(joinRes.call.guestName).not.toContain("\n");

          const { request, callbacks } = yield* Deferred.await(joinedReady);
          expect(request.url).toBe("https://meet.google.com/abc-defg-hij?hl=en");
          expect(request.avatar).toEqual({
            label: "Avatar-bot-1",
            seed: "bot-1:seed",
            hue: 280,
          });

          // Global 1-active-call cap blocks a DIFFERENT agent while bot-1 is active
          const secondJoin = yield* meet
            .action({
              _tag: "join",
              agentId: "bot-2",
              codeOrUrl: "xyz-uvwx-rst",
            })
            .pipe(Effect.result);
          expect(secondJoin._tag).toBe("Failure");
          if (secondJoin._tag === "Failure") {
            expect(secondJoin.failure.message).toBe(MEET_STATUS.busy);
          }

          // waiting-admit -> appendTranscript transitions to joined
          yield* callbacks.onStatus("waiting-admit");
          const afterAppend = yield* meet.action({
            _tag: "appendTranscript",
            callId,
            speaker: "Alice",
            text: "Manual line while waiting",
          });
          expect(afterAppend._tag === "call" && afterAppend.call.status).toBe("joined");

          // DOM captions are ignored (no duplication against audio transcription)
          yield* callbacks.onTextEvent({
            speaker: "Alice",
            text: "Duplicate DOM caption",
            source: "caption",
          });
          yield* callbacks.onTextEvent({
            id: "chat-1",
            speaker: "Carol",
            text: "Link pasted in chat",
            source: "chat",
          });
          // Same chat message id is deduplicated
          yield* callbacks.onTextEvent({
            id: "chat-1",
            speaker: "Carol",
            text: "Link pasted in chat",
            source: "chat",
          });

          const mid = yield* meet.action({ _tag: "getCall", callId });
          expect(mid._tag).toBe("call");
          if (mid._tag === "call") {
            expect(mid.call.transcript.map((t) => t.text)).toEqual([
              "Manual line while waiting",
              "Link pasted in chat",
            ]);
          }

          // Leave tears down cleanly and rejects subsequent setModelSettings on ended call
          const left = yield* meet.action({ _tag: "leave", callId });
          expect(left._tag === "call" && left.call.status).toBe("ended");
          expect(closedCount).toBe(1);
          yield* meet.waitForSummaries();

          const switchEnded = yield* meet
            .action({
              _tag: "setModelSettings",
              callId,
              modelId: "whisper-small",
            })
            .pipe(Effect.result);
          expect(switchEnded._tag).toBe("Failure");
          if (switchEnded._tag === "Failure") {
            expect(switchEnded.failure.message).toBe(MEET_STATUS.missing);
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "wires dynamic model catalog, queuedModels FIFO on switchModel, automatic fallback on error, PCM bounds, and segment.gap",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-models-" });

          const ready = yield* Deferred.make<BotMeetDriverCallbacks>();
          let nextSwitchQueued = 2;
          const statusEvents: string[] = [];

          const fakeDriver: BotMeetBrowserDriver = {
            join: (_req, callbacks) =>
              Effect.sync(() => {
                Deferred.doneUnsafe(ready, Exit.succeed(callbacks));
                return {
                  switchModel: () => Effect.succeed(nextSwitchQueued),
                  close: () => Effect.void,
                };
              }),
          };

          const meet = yield* makeBotMeet(dir, () => {}, {
            driver: fakeDriver,
            availableModels: () => ["parakeet-v3", "whisper-large-v3", "custom-cloud"],
            serverModelName: () => "Custom Whisper Server",
            onStatusEvent: (event) => statusEvents.push(event.text),
          });

          const usedModels: string[] = [];
          let failCustomCloud = false;
          meet.bindTranscribe((pcm16, modelId) => {
            const resolved = modelId ?? "unknown";
            usedModels.push(`${resolved}:${pcm16.byteLength}`);
            if (failCustomCloud && resolved === "custom-cloud") {
              return Effect.fail(
                new OpenBotChannelError({ reason: "failed", message: "Cloud STT unreachable" }),
              );
            }
            return Effect.succeed(`Heard (${resolved})`);
          });

          const snap = meet.snapshot();
          expect(snap.modelSettings.available).toEqual([
            "parakeet-v3",
            "whisper-large-v3",
            "custom-cloud",
          ]);
          expect(snap.modelSettings.defaultModelId).toBe("parakeet-v3");
          expect(snap.modelSettings.serverModelName).toBe("Custom Whisper Server");

          const joined = yield* meet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "abc-defg-hij",
            modelId: "parakeet-v3",
          });
          expect(joined._tag).toBe("call");
          if (joined._tag !== "call") return;
          const callId = joined.call.id;
          const callbacks = yield* Deferred.await(ready);
          yield* callbacks.onStatus("joined");

          // Switch to custom-cloud with 2 buffered segments already queued in browser
          nextSwitchQueued = 2;
          yield* meet.action({ _tag: "setModelSettings", callId, modelId: "custom-cloud" });

          // First 2 audio segments drain under parakeet-v3 (FIFO), 3rd uses custom-cloud
          yield* callbacks.onAudioSegment({ pcm16: new Uint8Array(100), speaker: "Alice" });
          yield* callbacks.onAudioSegment({ pcm16: new Uint8Array(200), speaker: "Alice" });
          yield* callbacks.onAudioSegment({
            pcm16: new Uint8Array(300),
            speaker: "Alice",
            gap: true,
          });
          expect(usedModels).toEqual(["parakeet-v3:100", "parakeet-v3:200", "custom-cloud:300"]);
          expect(statusEvents).toContain(MEET_STATUS.gap);

          // PCM size/parity bounds: reject empty, odd length, and > 400,000 bytes without calling transcriber
          const beforeBounds = usedModels.length;
          yield* callbacks.onAudioSegment({ pcm16: new Uint8Array(0), speaker: "Alice" });
          yield* callbacks.onAudioSegment({ pcm16: new Uint8Array(101), speaker: "Alice" });
          yield* callbacks.onAudioSegment({ pcm16: new Uint8Array(400_002), speaker: "Alice" });
          expect(usedModels.length).toBe(beforeBounds);

          // Automatic fallback to default model ("parakeet-v3") when custom-cloud errors
          failCustomCloud = true;
          yield* callbacks.onAudioSegment({ pcm16: new Uint8Array(400), speaker: "Bob" });
          expect(usedModels.slice(-2)).toEqual(["custom-cloud:400", "parakeet-v3:400"]);
          expect(statusEvents).toContain(MEET_STATUS.modelFallback);

          const updated = yield* meet.action({ _tag: "getCall", callId });
          expect(updated._tag === "call" && updated.call.modelId).toBe("parakeet-v3");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "runs wake-word & @mention assistant loop, mid-flight correction/cancellation, MeetWork web search + files (.txt/.xlsx), beforeCommit, thinking state, and reply safety",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-assistant-" });

          // Unit assertions for wake-word, chat mention, correction, 64KB context, and publicQuery
          expect(addressedTo("Hey OpenBot, what is the budget?", "Scout")).toBe(
            "what is the budget?",
          );
          expect(addressedTo("OK open pot, recap this", "Scout")).toBe("recap this");
          expect(addressedTo("Hey Scout", "Scout")).toBe("");
          expect(mentionedInMeetChat("@Scout summarize decisions", "Scout")).toBe(
            "summarize decisions",
          );
          expect(cancelMeetRequest("Actually, never mind please")).toBe(true);
          expect(changeMeetRequest("weather in Paris", "actually London", false)).toEqual({
            kind: "correct",
            request: "weather in London",
            target: "London",
          });
          expect(changeMeetRequest("weather in Paris", "what about Berlin?", false)).toEqual({
            kind: "add",
            request: "weather in Berlin",
            target: "Berlin",
          });
          expect(reviseInOneBreath("weather in Paris, actually London")).toBe("weather in London");
          expect(
            publicQuery("weather London", {
              question: { source: "speech", name: "Alice", text: "What is the weather in London?" },
            }),
          ).toBe("weather london");
          // Rejects participant name or non-question words in search query
          expect(
            publicQuery("Alice weather", {
              question: { source: "speech", name: "Alice", text: "What is the weather in London?" },
            }),
          ).toBeUndefined();
          expect(
            publicQuery("secret project", {
              question: { source: "speech", name: "Alice", text: "What is the weather in London?" },
            }),
          ).toBeUndefined();

          // 64KB meetingContext truncation
          const bigHistory: MeetEntry[] = Array.from({ length: 400 }, (_, i) => ({
            source: "speech",
            name: "Alice",
            text:
              i === 10
                ? `Key alpha_unique_milestone discussion ${"x".repeat(200)}`
                : `Routine chatter line ${i} ${"y".repeat(220)}`,
          }));
          const ctx = meetingContext(bigHistory, {
            source: "speech",
            name: "Bob",
            text: "Tell me about alpha_unique_milestone",
          });
          expect(ctx.partial).toBe(true);
          expect(JSON.stringify(ctx.history).length).toBeLessThanOrEqual(64_000);
          expect(ctx.history.some((e) => e.text.includes("alpha_unique_milestone"))).toBe(true);

          // Test xlsx & txt file generation via makeMeetFile
          const xlsx = makeMeetFile({
            tool: "create_spreadsheet",
            name: "con",
            rows: [
              ["Item", "Amount", "Approved"],
              ["Hosting", 120, true],
            ],
          });
          expect(xlsx.name).toBe("Meet.xlsx");
          expect(xlsx.mimeType).toBe(XLSX_MIME_TYPE);
          const unpacked = unzipSync(xlsx.bytes);
          expect(unpacked["xl/worksheets/sheet1.xml"]).toBeDefined();
          const sheetXml = new TextDecoder().decode(unpacked["xl/worksheets/sheet1.xml"]);
          expect(sheetXml).toContain("Hosting");
          expect(sheetXml).toContain("<v>120</v>");
          expect(sheetXml).toContain('state="frozen"');

          // Integrated assistant loop test
          const ready = yield* Deferred.make<BotMeetDriverCallbacks>();
          const thinkingStates: boolean[] = [];
          const postedReplies: Array<{ readonly text: string; readonly requester?: string }> = [];
          const savedAttachments: MeetFile[] = [];
          const searches: string[] = [];
          let pendingSpeaker = false;
          let beforeCommitChecked = false;
          let fakeNow = Date.parse("2026-01-01T10:00:00.000Z");

          const fakeDriver: BotMeetBrowserDriver = {
            join: (_req, callbacks) =>
              Effect.sync(() => {
                Deferred.doneUnsafe(ready, Exit.succeed(callbacks));
                return {
                  setThinking: (active) =>
                    Effect.sync(() => {
                      thinkingStates.push(active);
                    }),
                  pendingInput: (_speaker) =>
                    Effect.sync(() => {
                      beforeCommitChecked = true;
                      const current = pendingSpeaker;
                      pendingSpeaker = false;
                      return current;
                    }),
                  postReply: (text, requester) =>
                    Effect.sync(() => {
                      postedReplies.push(requester ? { text, requester } : { text });
                    }),
                  close: () => Effect.void,
                };
              }),
          };

          const firstGenStarted = yield* Deferred.make<void>();
          const releaseFirstGen = yield* Deferred.make<void>();
          let replyStep = 0;

          const meet = yield* makeBotMeet(dir, () => {}, {
            driver: fakeDriver,
            now: () => fakeNow,
            thinkingDelayMs: 60_000,
            transcribe: (pcm16) => Effect.succeed(new TextDecoder().decode(pcm16)),
            searchWeb: (query) =>
              Effect.sync(() => {
                searches.push(query);
                return `Forecast for ${query}: 18C sunny`;
              }),
            saveAttachment: ({ file }) =>
              Effect.sync(() => {
                savedAttachments.push(file);
                return `att-${savedAttachments.length}`;
              }),
            generateReply: ({ prompt, purpose }) =>
              Effect.gen(function* () {
                if (purpose === "summary") {
                  return {
                    summary: "Checked London weather and saved budget workbook.",
                    decisions: ["Ship Q3 plan"],
                    actions: [{ task: "Share workbook", owner: "Alice", deadline: "Friday" }],
                    questions: ["Confirm EU launch date"],
                  };
                }
                replyStep += 1;
                if (replyStep === 1) {
                  // Slow Paris request that gets interrupted by mid-flight correction to London
                  Deferred.doneUnsafe(firstGenStarted, Exit.void);
                  yield* Deferred.await(releaseFirstGen);
                  return { reply: "Paris is 12C" };
                }
                if (prompt.includes('"text":"give unsafe link"')) {
                  return { reply: "See https://evil.example.com for details" };
                }
                if (prompt.includes('"text":"make a budget spreadsheet"')) {
                  return {
                    tool: "create_spreadsheet",
                    name: "Q3 Budget",
                    rows: [
                      ["Category", "USD"],
                      ["Cloud", 500],
                    ],
                  };
                }
                if (prompt.includes("Forecast for weather london")) {
                  return { reply: "London is 18C and sunny." };
                }
                if (prompt.includes("weather in London")) {
                  return { tool: "search_web", query: "weather London" };
                }
                return { reply: "Acknowledged." };
              }),
          });

          const joined = yield* meet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "abc-defg-hij",
            guestName: "Scout",
          });
          expect(joined._tag).toBe("call");
          if (joined._tag !== "call") return;
          const callId = joined.call.id;
          const callbacks = yield* Deferred.await(ready);
          yield* callbacks.onStatus("joined");

          // 1. Bare wake-word followed within 6s by question -> triggers slow Paris turn, then corrected mid-flight to London
          const pcmOf = (s: string) => {
            const bytes = new TextEncoder().encode(s);
            return bytes.byteLength % 2 === 0 ? bytes : new Uint8Array([...bytes, 32]);
          };
          yield* callbacks.onAudioSegment({ pcm16: pcmOf("Hey Scout"), speaker: "Alice" });
          fakeNow += 2_000;
          yield* callbacks.onAudioSegment({
            pcm16: pcmOf("what is the weather in Paris?"),
            speaker: "Alice",
          });
          yield* Deferred.await(firstGenStarted);

          // Mid-flight correction interrupts Paris and runs London with search_web
          fakeNow += 1_000;
          pendingSpeaker = true;
          yield* callbacks.onAudioSegment({
            pcm16: pcmOf("Actually London"),
            speaker: "Alice",
          });
          Deferred.doneUnsafe(releaseFirstGen, Exit.void);
          yield* meet.waitForReplies(callId);

          expect(searches).toEqual(["weather london"]);
          expect(beforeCommitChecked).toBe(true);
          expect(postedReplies.some((r) => r.text === "Switching to London…")).toBe(true);
          expect(postedReplies.some((r) => r.text === "London is 18C and sunny.")).toBe(true);
          expect(postedReplies.some((r) => r.text.includes("Paris"))).toBe(false);
          expect(thinkingStates[0]).toBe(true);
          expect(thinkingStates.at(-1)).toBe(false);

          // 2. Chat @mention triggers create_spreadsheet via MeetWork
          yield* callbacks.onTextEvent({
            id: "msg-sheet",
            speaker: "Bob",
            text: "@Scout make a budget spreadsheet",
            source: "chat",
          });
          yield* meet.waitForReplies(callId);
          expect(savedAttachments).toHaveLength(1);
          expect(savedAttachments[0]?.name).toBe("Q3-Budget.xlsx");
          expect(postedReplies.some((r) => r.text.includes("Q3-Budget.xlsx"))).toBe(true);

          // 3. Unsafe reply with URL is blocked from being posted into Meet chat
          const postedBeforeUnsafe = postedReplies.length;
          yield* callbacks.onTextEvent({
            id: "msg-unsafe",
            speaker: "Bob",
            text: "@Scout give unsafe link",
            source: "chat",
          });
          yield* meet.waitForReplies(callId);
          expect(postedReplies.length).toBe(postedBeforeUnsafe);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "generates post-call structured summary with noteExcerpts fallback and exposes savedMeetingContext across restarts",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-notes-" });

          const summaries: BotMeetSummaryEvent[] = [];
          const meet = yield* makeBotMeet(dir, () => {}, {
            enableBrowserLaunch: false,
            onSummary: (event) => {
              summaries.push(event);
            },
            generateReply: ({ purpose }) =>
              purpose === "summary"
                ? Effect.succeed({
                    summary: "Team agreed to launch on Tuesday.",
                    decisions: ["Launch Tuesday"],
                    actions: [{ task: "Prepare release notes", owner: "Maya", deadline: "Monday" }],
                    questions: ["Who owns monitoring?"],
                  })
                : Effect.succeed({ reply: "" }),
          });

          const joined = yield* meet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "abc-defg-hij",
            threadId: "thread-meet-1",
          });
          expect(joined._tag).toBe("call");
          if (joined._tag !== "call") return;
          const callId = joined.call.id;

          yield* meet.action({
            _tag: "appendTranscript",
            callId,
            speaker: "Maya",
            text: "We decided to launch Tuesday and I will prepare release notes by Monday.",
          });
          yield* meet.action({ _tag: "leave", callId });
          yield* meet.waitForSummaries();

          expect(summaries).toHaveLength(1);
          expect(summaries[0]?.itemType).toBe("meet-summary");
          expect(summaries[0]?.threadId).toBe("thread-meet-1");
          expect(summaries[0]?.summary).toContain("**Meeting summary**");
          expect(summaries[0]?.summary).toContain("Launch Tuesday");
          expect(summaries[0]?.summary).toContain("Prepare release notes (Maya, Monday)");
          expect(meet.getSummary(callId)).toBe(summaries[0]?.summary);
          expect(meet.getSummary("thread-meet-1")).toBe(summaries[0]?.summary);

          const context = meet.savedMeetingContext("thread-meet-1", "When is launch?");
          expect(context).toContain("This thread belongs to a Google Meet.");
          expect(context).toContain("launch Tuesday");

          // Persisted across restart
          const restarted = yield* makeBotMeet(dir, () => {}, { enableBrowserLaunch: false });
          expect(restarted.getSummary("thread-meet-1")).toContain("Launch Tuesday");
          expect(restarted.savedMeetingContext("thread-meet-1", "release notes")).toContain(
            "prepare release notes",
          );

          // Fallback to noteExcerpts when no generator is configured
          const fallbackMeet = yield* makeBotMeet(
            yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-fallback-" }),
            () => {},
            { enableBrowserLaunch: false },
          );
          const fallbackJoin = yield* fallbackMeet.action({
            _tag: "join",
            agentId: "bot-1",
            codeOrUrl: "xyz-uvwx-rst",
          });
          if (fallbackJoin._tag !== "call") return;
          yield* fallbackMeet.action({
            _tag: "appendTranscript",
            callId: fallbackJoin.call.id,
            speaker: "Liam",
            text: "We agreed the deadline is Friday.",
          });
          yield* fallbackMeet.action({ _tag: "leave", callId: fallbackJoin.call.id });
          yield* fallbackMeet.waitForSummaries();
          const fallbackSummary = fallbackMeet.getSummary(fallbackJoin.call.id);
          expect(fallbackSummary).toContain(MEET_STATUS.noSummary);
          expect(fallbackSummary).toContain("Liam: We agreed the deadline is Friday.");
          expect(noteExcerpts([])).toBe(MEET_STATUS.summaryUnavailable);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "parses /meet commands (bare links, EN/PL join phrases, leave, reconnect, retry <uuid>, 30-min retry) and carries discussion/work/model across reconnect",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-meet-cmd-" });

          // Command parsing parity
          expect(meetCode("https://meet.google.com/abc-defg-hij")).toBe("abc-defg-hij");
          expect(meetCode("/meet https://meet.google.com/abc-defg-hij?pli=1")).toBe("abc-defg-hij");
          expect(
            meetCode(
              "Can you please join the meeting and take notes https://meet.google.com/abc-defg-hij",
            ),
          ).toBe("abc-defg-hij");
          expect(
            meetCode(
              "Proszę dołącz do spotkania i zrób notatki https://meet.google.com/abc-defg-hij",
            ),
          ).toBe("abc-defg-hij");
          expect(meetCommand({ text: "/meet leave" })).toBe(true);
          expect(meetAction("/meet quit")).toBe("leave");
          expect(meetAction("/meet cancel")).toBe("leave");
          expect(meetAction("/meet reconnect")).toBe("reconnect");
          const sampleUuid = "11111111-2222-4333-8444-555555555555";
          expect(meetAction(`/meet retry ${sampleUuid}`)).toBe(`retry ${sampleUuid}`);
          expect(removedMeetCommand("/meet share-link foo")).toBe(true);
          expect(isMeetRetryMessage({ text: "try again!" })).toBe(true);
          expect(isMeetRetryMessage({ text: "spróbuj ponownie" })).toBe(true);

          const baseMs = Date.parse("2026-01-01T12:00:00.000Z");
          const recentHistory = [
            {
              id: "m1",
              author: "user" as const,
              source: "user",
              status: "completed",
              text: "https://meet.google.com/abc-defg-hij",
              createdAt: DateTime.formatIso(DateTime.makeUnsafe(baseMs - 5 * 60_000)),
              senderId: "u1",
            },
            {
              id: "m2",
              author: "system" as const,
              itemType: "call-status",
              status: "completed",
              text: MEET_STATUS.admitTimeout("Scout"),
              createdAt: DateTime.formatIso(DateTime.makeUnsafe(baseMs - 1 * 60_000)),
            },
          ];
          expect(findRetryInvite(recentHistory, { senderId: "u1", nowMs: baseMs })).toEqual({
            code: "abc-defg-hij",
            requestId: "m1",
          });
          // Outside 30-min window returns undefined
          expect(
            findRetryInvite(recentHistory, {
              senderId: "u1",
              nowMs: baseMs + MEET_RETRY_WINDOW_MS + 60_000,
            }),
          ).toBeUndefined();

          // Reconnect carries discussion, work, modelId, and interrupted request retry
          const join1Ready = yield* Deferred.make<BotMeetDriverCallbacks>();
          const join2Ready = yield* Deferred.make<BotMeetDriverCallbacks>();
          let joinCount = 0;
          const posted: string[] = [];
          const firstReplyStarted = yield* Deferred.make<void>();
          const blockFirstReply = yield* Deferred.make<void>();
          let genCount = 0;

          const fakeDriver: BotMeetBrowserDriver = {
            join: (_req, callbacks) =>
              Effect.sync(() => {
                joinCount += 1;
                if (joinCount === 1) Deferred.doneUnsafe(join1Ready, Exit.succeed(callbacks));
                else Deferred.doneUnsafe(join2Ready, Exit.succeed(callbacks));
                return {
                  switchModel: () => Effect.succeed(0),
                  postReply: (text) =>
                    Effect.sync(() => {
                      posted.push(text);
                    }),
                  close: () => Effect.void,
                };
              }),
          };

          const meet = yield* makeBotMeet(dir, () => {}, {
            driver: fakeDriver,
            now: () => baseMs,
            thinkingDelayMs: 60_000,
            generateReply: () =>
              Effect.gen(function* () {
                genCount += 1;
                if (genCount === 1) {
                  Deferred.doneUnsafe(firstReplyStarted, Exit.void);
                  yield* Deferred.await(blockFirstReply);
                }
                return { reply: "Resumed answer after reconnect." };
              }),
          });

          // 30-min conversational retry command joins automatically
          const retryJoin = yield* meet.handleCommand({
            agentId: "bot-1",
            text: "try again",
            senderId: "u1",
            recentMessages: recentHistory,
            guestName: "Scout",
          });
          expect(retryJoin.handled).toBe(true);
          expect(retryJoin.action).toBe("join");
          expect(retryJoin.call?.code).toBe("abc-defg-hij");
          const call1Id = retryJoin.call!.id;

          const callbacks1 = yield* Deferred.await(join1Ready);
          yield* callbacks1.onStatus("joined");
          yield* meet.action({
            _tag: "setModelSettings",
            callId: call1Id,
            modelId: "whisper-small",
          });

          // Start an in-flight request that will be interrupted by /meet reconnect
          yield* callbacks1.onTextEvent({
            id: "c1",
            speaker: "Alice",
            text: "@Scout check Q4 numbers",
            source: "chat",
          });
          yield* Deferred.await(firstReplyStarted);

          // /meet reconnect carries over modelId, discussion, and interrupted request
          const reconnected = yield* meet.handleCommand({
            agentId: "bot-1",
            text: "/meet reconnect",
          });
          expect(reconnected.handled).toBe(true);
          expect(reconnected.action).toBe("reconnect");
          expect(reconnected.call?.code).toBe("abc-defg-hij");
          expect(reconnected.call?.modelId).toBe("whisper-small");
          const call2Id = reconnected.call!.id;
          Deferred.doneUnsafe(blockFirstReply, Exit.void);

          const callbacks2 = yield* Deferred.await(join2Ready);
          yield* callbacks2.onStatus("joined");

          const interrupted = meet.getInterruptedRequests(call2Id);
          expect(interrupted).toHaveLength(1);
          expect(interrupted[0]?.text).toBe("check Q4 numbers");

          // /meet retry <uuid> resumes the interrupted request
          const retried = yield* meet.handleCommand({
            agentId: "bot-1",
            text: `/meet retry ${interrupted[0]!.id}`,
          });
          expect(retried.handled).toBe(true);
          expect(retried.action).toBe("retry");
          yield* meet.waitForReplies(call2Id);
          expect(posted).toContain("Resumed answer after reconnect.");

          // /meet leave ends the reconnected call
          const left = yield* meet.handleCommand({
            agentId: "bot-1",
            text: "/meet leave",
          });
          expect(left.handled).toBe(true);
          expect(left.action).toBe("leave");
          expect(left.call?.status).toBe("ended");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect("guards every page evaluation against origin/pathname navigation changes", () =>
    Effect.gen(function* () {
      let currentUrl = "https://meet.google.com/abc-defg-hij?hl=en";
      const executedScripts: string[] = [];
      const evalPage = createGuardedPageEvaluator(
        {
          url: () => currentUrl,
          evaluate: async (script) => {
            executedScripts.push(script);
            return true;
          },
        },
        "https://meet.google.com",
        "/abc-defg-hij",
      );

      const ok = yield* evalPage("1 + 1");
      expect(ok).toBe(true);
      expect(executedScripts[0]).toContain('location.origin !== "https://meet.google.com"');
      expect(executedScripts[0]).toContain('location.pathname !== "/abc-defg-hij"');

      // Navigate to a different meeting pathname -> blocked before evaluate()
      currentUrl = "https://meet.google.com/zzz-zzzz-zzz?hl=en";
      const pathChanged = yield* evalPage("1 + 1").pipe(Effect.result);
      expect(pathChanged._tag).toBe("Failure");
      if (pathChanged._tag === "Failure") {
        expect(pathChanged.failure.message).toContain("Meeting page changed");
      }
      expect(executedScripts).toHaveLength(1);

      // Navigate to a different origin -> blocked before evaluate()
      currentUrl = "https://evil.example.com/abc-defg-hij";
      const originChanged = yield* evalPage("1 + 1").pipe(Effect.result);
      expect(originChanged._tag).toBe("Failure");
      expect(executedScripts).toHaveLength(1);
    }),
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
});
