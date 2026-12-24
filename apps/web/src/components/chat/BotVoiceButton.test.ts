import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { resolveEffectiveReadAloudSettings } from "../../speech/dictatedBotReply";
import {
  createGeminiLiveVoiceCall,
  extractGeminiLiveRecentToolResult,
  extractGeminiLiveThreadReply,
  type GeminiLiveAskOutcome,
} from "./BotVoiceButton";

const fakeOpenMicrophone = async (): Promise<MediaStream> =>
  ({
    getAudioTracks: () => [{ enabled: true, stop: vi.fn() }],
    getTracks: () => [{ stop: vi.fn() }],
  }) as unknown as MediaStream;

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  binaryType = "arraybuffer";
  readonly sent: string[] = [];
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

class FakeAudioContext {
  readonly sampleRate = 16_000;
  readonly currentTime = 0;
  readonly destination = {};

  createGain() {
    return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
  }

  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }

  createScriptProcessor() {
    return {
      addEventListener: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  close() {
    return Promise.resolve();
  }
}

describe("createGeminiLiveVoiceCall ask_agent flow", () => {
  afterEach(() => {
    FakeWebSocket.instances = [];
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends toolResponse with the agent answer and exits thinking phase", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("AudioContext", FakeAudioContext);

    let resolveAsk!: (outcome: GeminiLiveAskOutcome) => void;
    const askSession = vi.fn(
      () =>
        new Promise<GeminiLiveAskOutcome>((resolve) => {
          resolveAsk = resolve;
        }),
    );

    const call = createGeminiLiveVoiceCall({
      startSession: async () => ({
        sessionId: "sess-1",
        token: "tok-1",
        setup: JSON.stringify({ setup: { model: "gemini" } }),
      }),
      stopSession: async () => undefined,
      askSession,
      disconnectedMessage: () => "Disconnected",
      startFailedMessage: () => "Failed",
      askTimeoutMs: 5_000,
      openMicrophone: fakeOpenMicrophone,
    });

    await call.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.emit("open", {});
    ws.emit("message", { data: JSON.stringify({ setupComplete: {} }) });
    expect(call.getSnapshot().phase).toBe("listening");

    ws.emit("message", {
      data: JSON.stringify({
        toolCall: {
          functionCalls: [{ id: "call-1", name: "ask_agent", args: { request: "Check deploy" } }],
        },
      }),
    });
    expect(call.getSnapshot().phase).toBe("thinking");
    expect(askSession).toHaveBeenCalledTimes(1);

    resolveAsk({ ok: true, text: "Deploy is green." });
    await vi.waitFor(() => {
      expect(call.getSnapshot().phase).toBe("listening");
    });

    const toolMessages = ws.sent
      .map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .filter((msg) => "toolResponse" in msg);
    expect(toolMessages).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "call-1",
              name: "ask_agent",
              response: { result: "Deploy is green.", scheduling: "WHEN_IDLE" },
            },
          ],
        },
      },
    ]);

    call.end();
  });

  it("recovers from thinking with a toolResponse error when ask_agent times out", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("AudioContext", FakeAudioContext);

    let aborted = false;
    const askSession = vi.fn(
      (_input, signal: AbortSignal) =>
        new Promise<GeminiLiveAskOutcome>(() => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    );

    const call = createGeminiLiveVoiceCall({
      startSession: async () => ({
        sessionId: "sess-2",
        token: "tok-2",
        setup: JSON.stringify({ setup: { model: "gemini" } }),
      }),
      stopSession: async () => undefined,
      askSession,
      disconnectedMessage: () => "Disconnected",
      startFailedMessage: () => "Failed",
      askTimeoutMs: 1_000,
      openMicrophone: fakeOpenMicrophone,
    });

    await call.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.emit("open", {});
    ws.emit("message", { data: JSON.stringify({ setupComplete: {} }) });
    ws.emit("message", {
      data: JSON.stringify({
        toolCall: {
          functionCalls: [{ id: "call-timeout", name: "ask_agent", args: { request: "Slow op" } }],
        },
      }),
    });
    expect(call.getSnapshot().phase).toBe("thinking");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(aborted).toBe(true);
    expect(call.getSnapshot().phase).toBe("listening");
    const toolMessages = ws.sent
      .map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .filter((msg) => "toolResponse" in msg);
    expect(toolMessages).toHaveLength(1);
    expect(toolMessages[0]).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: "call-timeout",
            name: "ask_agent",
            response: { error: "The agent timed out before answering." },
          },
        ],
      },
    });

    call.end();
  });
});

describe("extractGeminiLiveThreadReply", () => {
  it("ignores pre-ask baseline messages and resolves the new completed assistant reply", () => {
    const baseline = {
      knownRunIds: new Set(["run-old"]),
      knownMessageIds: new Set(["u-old", "a-old"]),
    };
    const runningThread = {
      runs: [
        { id: "run-old", status: "completed", userMessageId: "u-old" },
        { id: "run-new", status: "running", userMessageId: "u-new" },
      ],
      messages: [
        { id: "u-old", role: "user", runId: "run-old", text: "old", streaming: false },
        { id: "a-old", role: "assistant", runId: "run-old", text: "old reply", streaming: false },
        { id: "u-new", role: "user", runId: "run-new", text: "new", streaming: false },
      ],
      turnItems: [
        {
          type: "assistant_message",
          runId: "run-old",
          messageId: "a-old",
          streaming: false,
          delivery: "sync",
          phase: "final_answer",
        },
      ],
    } as unknown as Parameters<typeof extractGeminiLiveThreadReply>[0];

    expect(extractGeminiLiveThreadReply(runningThread, baseline)).toBeNull();

    const completedThread = {
      runs: [
        { id: "run-old", status: "completed", userMessageId: "u-old" },
        { id: "run-new", status: "completed", userMessageId: "u-new" },
      ],
      messages: [
        ...runningThread.messages,
        {
          id: "a-new",
          role: "assistant",
          runId: "run-new",
          text: "All tests pass.",
          streaming: false,
        },
      ],
      turnItems: [
        ...runningThread.turnItems,
        {
          type: "assistant_message",
          runId: "run-new",
          messageId: "a-new",
          streaming: false,
          delivery: "sync",
          phase: "final_answer",
        },
      ],
    } as unknown as Parameters<typeof extractGeminiLiveThreadReply>[0];

    expect(extractGeminiLiveThreadReply(completedThread, baseline)).toEqual({
      ok: true,
      text: "All tests pass.",
    });
  });

  it("ignores older runs on an unmounted pre-existing thread when onlyRunId targets the new run", () => {
    const staleThread = {
      runs: [
        { id: "run-stale", status: "completed", userMessageId: "u-stale" },
        { id: "run-fresh", status: "running", userMessageId: "u-fresh" },
      ],
      messages: [
        { id: "u-stale", role: "user", runId: "run-stale", text: "old", streaming: false },
        {
          id: "a-stale",
          role: "assistant",
          runId: "run-stale",
          text: "stale answer from earlier session",
          streaming: false,
        },
        { id: "u-fresh", role: "user", runId: "run-fresh", text: "new", streaming: false },
      ],
      turnItems: [
        {
          type: "assistant_message",
          runId: "run-stale",
          messageId: "a-stale",
          streaming: false,
          delivery: "sync",
          phase: "final_answer",
        },
      ],
    } as unknown as Parameters<typeof extractGeminiLiveThreadReply>[0];

    const onlyFreshBaseline = {
      knownRunIds: new Set<string>(),
      knownMessageIds: new Set<string>(),
      onlyRunId: "run-fresh",
    };

    expect(extractGeminiLiveThreadReply(staleThread, onlyFreshBaseline)).toBeNull();

    const completedFreshThread = {
      runs: [
        { id: "run-stale", status: "completed", userMessageId: "u-stale" },
        { id: "run-fresh", status: "completed", userMessageId: "u-fresh" },
      ],
      messages: [
        ...staleThread.messages,
        {
          id: "a-fresh",
          role: "assistant",
          runId: "run-fresh",
          text: "Fresh reply for this call.",
          streaming: false,
        },
      ],
      turnItems: [
        ...staleThread.turnItems,
        {
          type: "assistant_message",
          runId: "run-fresh",
          messageId: "a-fresh",
          streaming: false,
          delivery: "sync",
          phase: "final_answer",
        },
      ],
    } as unknown as Parameters<typeof extractGeminiLiveThreadReply>[0];

    expect(extractGeminiLiveThreadReply(completedFreshThread, onlyFreshBaseline)).toEqual({
      ok: true,
      text: "Fresh reply for this call.",
    });
  });
});

describe("extractGeminiLiveRecentToolResult", () => {
  it("matches server-pushed recentToolResults by sessionId and callId", () => {
    const snapshot = {
      geminiLive: {
        configured: true,
        activeSessionId: "sess-1",
        activeAgentId: "bot-dana",
        recentToolResults: [
          {
            sessionId: "sess-other",
            callId: "call-1",
            ok: true,
            result: "Wrong session",
            createdAt: "2026-12-19T00:00:00.000Z",
          },
          {
            sessionId: "sess-1",
            callId: "call-1",
            ok: true,
            result: "Direct server reply",
            createdAt: "2026-12-19T00:00:01.000Z",
          },
          {
            sessionId: "sess-1",
            callId: "call-err",
            ok: false,
            error: "Tool failed upstream",
            createdAt: "2026-12-19T00:00:02.000Z",
          },
          {
            sessionId: "sess-1",
            callId: "call-empty-err",
            ok: false,
            createdAt: "2026-12-19T00:00:03.000Z",
          },
        ],
      },
    };

    expect(
      extractGeminiLiveRecentToolResult(snapshot, "sess-1", "call-missing", "Fallback"),
    ).toBeNull();
    expect(extractGeminiLiveRecentToolResult(snapshot, "sess-1", "call-1", "Fallback")).toEqual({
      ok: true,
      text: "Direct server reply",
    });
    expect(extractGeminiLiveRecentToolResult(snapshot, "sess-1", "call-err", "Fallback")).toEqual({
      ok: false,
      error: "Tool failed upstream",
    });
    expect(
      extractGeminiLiveRecentToolResult(snapshot, "sess-1", "call-empty-err", "Fallback"),
    ).toEqual({
      ok: false,
      error: "Fallback",
    });
  });
});

describe("resolveEffectiveReadAloudSettings", () => {
  it("keeps local settings unchanged when server readRepliesAloud is false", () => {
    expect(resolveEffectiveReadAloudSettings(DEFAULT_READ_ALOUD_SETTINGS, false, true)).toBe(
      DEFAULT_READ_ALOUD_SETTINGS,
    );
  });

  it("enables readReplies and falls back to system speech when server readRepliesAloud is true", () => {
    expect(resolveEffectiveReadAloudSettings(DEFAULT_READ_ALOUD_SETTINGS, true, true)).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      readReplies: true,
      provider: "system",
    });
    expect(
      resolveEffectiveReadAloudSettings(
        { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "elevenlabs", readReplies: false },
        true,
        true,
      ),
    ).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "elevenlabs",
      readReplies: true,
    });
  });
});
