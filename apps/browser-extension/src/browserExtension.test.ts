import { describe, expect, it } from "vite-plus/test";
import { X_AGENT_LISTING_ID } from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
import {
  MAX_COMPOSER_ATTACHMENTS,
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_IMAGE_ATTACHMENT_BYTES,
  decodeAttachmentUploadUrlResponse,
  formatAttachmentSize,
  normalizeAttachmentFileName,
  toChatAttachmentPayload,
  uploadComposerAttachment,
  validateComposerAttachment,
} from "./attachments.ts";
import {
  DEFAULT_DICTATION_TRANSCRIPTION_OPTIONS,
  DICTATION_EVENT_MESSAGE,
  DICTATION_MESSAGE,
  DICTATION_OFFSCREEN_MESSAGE,
  type SpeechRecognitionErrorEventLike,
  type SpeechRecognitionEventLike,
  type SpeechRecognitionLike,
  appendVoiceTranscript,
  computeAudioLevel,
  decodeBase64ToBytes,
  decodeDictationEvent,
  decodeDictationRequest,
  decodeDictationStopResponse,
  encodeBytesToBase64,
  encodeVoiceTranscribeBody,
  formatDictationDuration,
  getWebSpeechRecognitionCtor,
  pcm16ToFloat32Bytes,
  resampleMonoTo16kPcm16,
  startWebSpeechDictation,
  transcribePcm16OnServer,
} from "./dictation.ts";
import {
  EXTERNAL_PING_TYPE,
  EXTERNAL_SIGN_IN_TYPE,
  clearPendingExternalSignIn,
  decodeExternalExtensionRequest,
  extractSenderOrigin,
  isAllowedExternalSignInOrigin,
  isLoopbackOrigin,
  isTrustedWebOrigin,
  readPendingExternalSignIn,
  writePendingExternalSignIn,
} from "./external-auth.ts";
import { buildExtensionManifest } from "../vite.config.ts";
import {
  classifyConnectionBlock,
  hasHostPermission,
  hostFromUrl,
  originMatchPattern,
  probeServerConnection,
  requestHostPermission,
} from "./host-connection.ts";
import {
  LOCALE_OPTIONS,
  SUPPORTED_LOCALES,
  applyLocalePreference,
  loadLocaleCatalog,
  localeDirection,
  resolveExtensionLocale,
  t,
} from "./i18n/index.ts";
import { enMessages } from "./i18n/locales/en.ts";
import {
  ICON_ANIMATIONS_KEY,
  getIconAnimations,
  onIconAnimationsChange,
  setIconAnimations,
  syncIconAnimations,
} from "./icon-animations.ts";
import {
  PANEL_PAGE,
  PANEL_WINDOW_SIZE,
  fitPanelToTab,
  openPanel,
  openPanelWindow,
  resetPanelWindowStateForTests,
} from "./panel-window.ts";
import { decodeCommand, decodePendingCommand } from "./protocol.ts";
import {
  CONFIG_KEY,
  readActiveServerId,
  readAsks,
  readConfig,
  readSavedServers,
  removeSavedServer,
  selectSavedServer,
  signOutSavedServer,
  upsertSavedServer,
  writeAsks,
} from "./storage.ts";
import {
  OpenBotRpcClient,
  type RpcSocketLike,
  buildWebSocketUrl,
  decodeAgentTaskMessages,
  decodeAgentTasks,
  decodeBotList,
  decodeChannelList,
  decodeChannelPage,
  decodeRpcExitError,
  decodeSidebarPins,
} from "./rpc-client.ts";
import {
  activeChannelWorkerNames,
  buildCreateBotPayload,
  buildCreateChannelPayload,
  buildUpdateBotPayload,
  filterBotsForQuery,
  filterChannelsForQuery,
  formatOutboxAge,
  formatOutboxCountdown,
  openTasksForBot,
  parseHomeQuery,
  resolvePinnedItems,
  visibleChannelMessages,
} from "./sidepanel-state.ts";
import { resolveXAgent, xServerFailed, xStatus } from "./x-agent.ts";
import {
  DEFAULT_X_LABELS,
  X_MESSAGE,
  decodeXRequest,
  decodeXSendResult,
  decodeXStatus,
} from "./x-messages.ts";
import { decodeOutbox, retryWait, stillSendable } from "./x-outbox.ts";
import { xPostMessage } from "./x-post-message.ts";

const SAMPLE_TIME = 1_770_000_000_000;

const SAMPLE_PAYLOAD = {
  message: "Please fact-check this claim",
  pageUrl: "https://x.com/alice/status/1800000000000000000",
  replyTo: 1,
  posts: [
    {
      authorName: "Bob",
      handle: "@bob",
      time: "2026-01-01T10:00:00.000Z",
      url: "https://x.com/bob/status/1799999999999999999",
      text: "Context post",
      article: "",
      media: [],
    },
    {
      authorName: "Alice",
      handle: "@alice",
      time: "2026-01-01T11:00:00.000Z",
      url: "https://x.com/alice/status/1800000000000000000",
      text: "Main target post",
      article: "Longer article note",
      media: ["https://pbs.twimg.com/media/example.png"],
    },
  ],
} as const;

describe("browser-extension protocol & RPC decoders", () => {
  it("decodes client-browser commands and builds authenticated WebSocket URLs", () => {
    expect(decodeCommand({ kind: "list_tabs" })).toEqual({ kind: "list_tabs" });
    expect(
      decodePendingCommand({
        requestId: "req-1",
        sessionId: "chrome-1",
        chromeKey: "ck-1",
        memberId: "local",
        agentId: "bot-1",
        agentName: "Atlas",
        createdAt: "2026-01-01T00:00:00.000Z",
        command: { kind: "open", url: "https://example.com" },
      }),
    ).toMatchObject({
      requestId: "req-1",
      command: { kind: "open", url: "https://example.com" },
    });

    expect(buildWebSocketUrl("http://localhost:3773/", "ticket-123")).toBe(
      "ws://localhost:3773/ws?orchestrationProtocol=2&wsTicket=ticket-123",
    );
    expect(buildWebSocketUrl("https://my.host.ts.net/sub/", "t+1")).toBe(
      "wss://my.host.ts.net/sub/ws?orchestrationProtocol=2&wsTicket=t%2B1",
    );
    expect(
      decodeRpcExitError({
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: { message: "Permission denied" } }],
      }),
    ).toBe("Permission denied");

    expect(
      decodeCommand({
        kind: "run_script",
        tabId: "tab-1",
        steps: [{ action: "snapshot" }],
      }),
    ).toEqual({
      kind: "run_script",
      tabId: "tab-1",
      steps: [{ action: "snapshot" }],
    });
    expect(() => decodeCommand({ kind: "evaluate", tabId: "tab-1", expression: "1+1" })).toThrow(
      /Unsupported client-browser command kind/u,
    );
    expect(() =>
      decodeCommand({
        kind: "run_script",
        tabId: "tab-1",
        steps: [{ action: "evaluate", expression: "1+1" }],
      }),
    ).toThrow(/Unsupported run_script step action/u);
  });

  it("preserves run_script approval asks across writeAsks and readAsks", async () => {
    const store: Record<string, unknown> = {};
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (entries: Record<string, unknown>) => {
            Object.assign(store, entries);
          },
          remove: async (key: string) => {
            delete store[key];
          },
        },
      },
    };
    try {
      const ask = {
        id: "ask-script-1",
        agentName: "Atlas",
        site: "https://example.com",
        kind: "site" as const,
        action: "run_script" as const,
        detail: "Run 3 browser steps",
      };
      await writeAsks([ask]);
      await expect(readAsks()).resolves.toEqual([ask]);
    } finally {
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome;
      } else {
        (globalThis as { chrome?: unknown }).chrome = originalChrome;
      }
    }
  });

  it("decodes bots, channels, channel pages, tasks, messages, and pins", () => {
    const bots = decodeBotList({
      bots: [
        {
          id: "bot-x",
          name: "X Desk",
          title: "Social triage",
          avatarUrl: null,
          avatarHue: 215,
          marketplaceSource: { listingId: X_AGENT_LISTING_ID },
        },
      ],
    });
    expect(bots).toHaveLength(1);
    expect(bots[0]?.marketplaceSource?.listingId).toBe(X_AGENT_LISTING_ID);

    const channels = decodeChannelList({
      channels: [
        {
          id: "ch-1",
          name: "ops",
          title: "Operations",
          archived: false,
          createdAt: "2026-01-01T00:00:00.000Z",
          leadAgentId: "bot-x",
          members: [{ agentId: "bot-x" }],
          unreadCount: 2,
          activeTasks: 1,
          lastMessage: {
            authorName: "X Desk",
            text: "Working on it",
            at: "2026-01-01T01:00:00.000Z",
          },
        },
      ],
    });
    expect(channels[0]).toMatchObject({ id: "ch-1", unreadCount: 2, activeTasks: 1 });

    const page = decodeChannelPage({
      channel: { id: "ch-1", name: "ops", title: "Operations", leadAgentId: "bot-x", members: [] },
      messages: [
        {
          id: "m-1",
          channelId: "ch-1",
          sequence: 1,
          own: true,
          author: { kind: "member", id: "local", name: "You" },
          taskId: null,
          superseded: false,
          message: { author: "user", text: "Status?" },
        },
      ],
      tasks: [{ id: "t-1", ownerAgentId: "bot-x", state: "running", error: null }],
      throughSequence: 1,
    });
    expect(page?.messages).toHaveLength(1);
    expect(page?.tasks[0]?.state).toBe("running");

    const tasks = decodeAgentTasks({
      tasks: [
        {
          id: "task-1",
          agentId: "bot-x",
          threadId: "th-1",
          title: "X Reply",
          state: "running",
          outcome: null,
          activeTurnId: "turn-1",
          progress: "Drafting reply",
          error: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:01:00.000Z",
        },
      ],
    });
    expect(tasks[0]?.progress).toBe("Drafting reply");

    expect(
      decodeAgentTaskMessages({
        messages: [{ id: "tm-1", role: "user", text: "Hi", createdAt: "2026-01-01T00:00:00.000Z" }],
      }),
    ).toHaveLength(1);

    expect(
      decodeSidebarPins({
        items: [
          { kind: "agent", id: "bot-x" },
          { kind: "channel", id: "ch-1" },
        ],
        folderItems: [],
        updatedAt: null,
      }),
    ).toEqual([
      { kind: "agent", id: "bot-x" },
      { kind: "channel", id: "ch-1" },
    ]);
  });

  it("preserves subscriptions across disconnect -> reconnect, guards stale connects, and handles array-batched frames", async () => {
    class FakeSocket implements RpcSocketLike {
      readyState = 0;
      readonly sent: string[] = [];
      private readonly openHandlers: Array<() => void> = [];
      private readonly messageHandlers: Array<(event: { readonly data: unknown }) => void> = [];
      private readonly errorHandlers: Array<() => void> = [];
      private readonly closeHandlers: Array<(event: { readonly code: number }) => void> = [];
      readonly url: string;

      constructor(url: string) {
        this.url = url;
      }

      send(data: string): void {
        this.sent.push(data);
      }

      close(): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        for (const handler of this.closeHandlers) handler({ code: 1000 });
      }

      emitOpen(): void {
        this.readyState = 1;
        for (const handler of this.openHandlers) handler();
      }

      emitMessage(data: string): void {
        for (const handler of this.messageHandlers) handler({ data });
      }

      addEventListener(type: "open", listener: () => void): void;
      addEventListener(
        type: "message",
        listener: (event: { readonly data: unknown }) => void,
      ): void;
      addEventListener(type: "error", listener: () => void): void;
      addEventListener(type: "close", listener: (event: { readonly code: number }) => void): void;
      addEventListener(type: string, listener: (...args: never[]) => void): void {
        if (type === "open") this.openHandlers.push(listener as () => void);
        else if (type === "message") {
          this.messageHandlers.push(listener as (event: { readonly data: unknown }) => void);
        } else if (type === "error") this.errorHandlers.push(listener as () => void);
        else if (type === "close") {
          this.closeHandlers.push(listener as (event: { readonly code: number }) => void);
        }
      }
    }

    const sockets: FakeSocket[] = [];
    const socketWaiters: Array<(socket: FakeSocket) => void> = [];
    const waitForSocket = (index: number): Promise<FakeSocket> =>
      sockets[index]
        ? Promise.resolve(sockets[index])
        : new Promise((resolve) => {
            socketWaiters.push(resolve);
          });
    const ticketResolvers: Array<(ticket: string) => void> = [];
    const client = new OpenBotRpcClient({
      fetch: (async () => {
        const ticket = await new Promise<string>((resolve) => {
          ticketResolvers.push(resolve);
        });
        return new Response(JSON.stringify({ ticket }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        const waiter = socketWaiters.shift();
        waiter?.(socket);
        return socket;
      },
    });

    const received: unknown[] = [];
    client.subscribe("openbot.bots.subscribe", {}, (val) => received.push(val));

    // Simulate fresh-install disconnect() before first connect().
    client.disconnect();

    // Start connect A, then supersede immediately with connect B.
    const connectA = client.connect("http://localhost:3773", "token-a");
    const connectB = client.connect("http://localhost:3773", "token-b");
    expect(ticketResolvers).toHaveLength(2);

    // Resolve stale ticket A first: must NOT open a socket.
    ticketResolvers[0]!("ticket-a");
    await connectA;
    expect(sockets).toHaveLength(0);

    // Resolve active ticket B: opens socket and re-sends subscription.
    const firstSocketPromise = waitForSocket(0);
    ticketResolvers[1]!("ticket-b");
    const sock1 = await firstSocketPromise;
    expect(sockets).toHaveLength(1);
    expect(sock1.url).toContain("wsTicket=ticket-b");
    sock1.emitOpen();
    await connectB;

    expect(sock1.sent).toHaveLength(1);
    const firstReq = JSON.parse(sock1.sent[0]!) as { id: string; tag: string };
    expect(firstReq.tag).toBe("openbot.bots.subscribe");

    // Deliver array-batched Effect RPC Chunk frame and verify Ack is sent.
    sock1.emitMessage(
      JSON.stringify([
        { _tag: "Pong" },
        { _tag: "Chunk", requestId: firstReq.id, values: [{ bots: [] }] },
      ]),
    );
    expect(received).toEqual([{ bots: [] }]);
    expect(sock1.sent.some((frame) => JSON.parse(frame)._tag === "Ack")).toBe(true);

    // Disconnect and reconnect: subscription must STILL be re-sent.
    client.disconnect();
    const secondSocketPromise = waitForSocket(1);
    const reconnect = client.connect("http://localhost:3773", "token-b");
    ticketResolvers[2]!("ticket-c");
    const sock2 = await secondSocketPromise;
    expect(sockets).toHaveLength(2);
    sock2.emitOpen();
    await reconnect;
    expect(sock2.sent.map((f) => JSON.parse(f).tag)).toEqual(["openbot.bots.subscribe"]);

    // dispose() permanently clears streams.
    client.dispose();
  });
});

describe("browser-extension X integration", () => {
  it("decodes X messages, statuses, send results, and formats post messages", () => {
    expect(decodeXRequest({ kind: X_MESSAGE, action: "rules" }, X_MESSAGE)).toEqual({
      kind: X_MESSAGE,
      action: "rules",
    });
    expect(
      decodeXRequest({ kind: X_MESSAGE, action: "send", payload: SAMPLE_PAYLOAD }, X_MESSAGE),
    ).toMatchObject({ kind: X_MESSAGE, action: "send" });

    expect(decodeXStatus({ ready: true, labels: DEFAULT_X_LABELS })).toEqual({
      ready: true,
      labels: DEFAULT_X_LABELS,
      reason: "",
      hint: "",
    });
    expect(decodeXStatus({ ready: false, reason: "no-x-agent", hint: "Pick one" })).toEqual({
      ready: false,
      labels: null,
      reason: "no-x-agent",
      hint: "Pick one",
    });
    expect(decodeXSendResult({ ok: true })).toEqual({ ok: true });
    expect(decodeXSendResult({ ok: false, error: "Offline", reached: false })).toEqual({
      ok: false,
      error: "Offline",
      reached: false,
    });

    const formatted = xPostMessage(SAMPLE_PAYLOAD);
    expect(formatted).toContain("Please fact-check this claim");
    expect(formatted).toContain("Earlier in the thread:");
    expect(formatted).toContain("Replying to:");
    expect(formatted).toContain("Alice (@alice)");
    expect(formatted).toContain("> Main target post");
    expect(formatted).toContain("Article:\n> Longer article note");
    expect(formatted).toContain("Pictures: https://pbs.twimg.com/media/example.png");
    expect(formatted).toContain("Post link: https://x.com/alice/status/1800000000000000000");
  });

  it("handles outbox expiration, retry backoff, and X agent resolution", () => {
    expect(retryWait(1)).toBe(30_000);
    expect(retryWait(3)).toBe(120_000);
    expect(retryWait(99)).toBe(1_800_000);

    const queued = decodeOutbox([
      {
        id: "post-1",
        payload: SAMPLE_PAYLOAD,
        createdAt: SAMPLE_TIME,
        attempts: 1,
        nextAt: SAMPLE_TIME + 30_000,
        error: "Offline",
        reachedAt: null,
      },
    ]);
    expect(queued).toHaveLength(1);
    const post = queued[0]!;
    expect(stillSendable(post, SAMPLE_TIME + 60_000)).toBe(true);
    expect(stillSendable(post, SAMPLE_TIME + 8 * 24 * 60 * 60 * 1_000)).toBe(false);
    expect(
      stillSendable({ ...post, reachedAt: SAMPLE_TIME }, SAMPLE_TIME + 24 * 60 * 60 * 1_000),
    ).toBe(false);

    const bots = [
      { id: "bot-a", name: "General" },
      { id: "bot-x", name: "X Desk", marketplaceSource: { listingId: X_AGENT_LISTING_ID } },
    ];
    expect(resolveXAgent(bots, "")?.id).toBe("bot-x");
    expect(resolveXAgent(bots, "bot-a")?.id).toBe("bot-a");
    expect(
      xStatus({
        bots: () => bots,
        preferredBotId: () => "",
        startTask: async () => ({ taskId: null }),
      }).ready,
    ).toBe(true);
    expect(
      xStatus({
        bots: () => [{ id: "bot-a", name: "General" }],
        preferredBotId: () => "",
        startTask: async () => ({ taskId: null }),
      }),
    ).toMatchObject({ ready: false, reason: "no-x-agent" });
    expect(xServerFailed(new Error("boom"))).toMatchObject({
      ready: false,
      reason: "server-failed (boom)",
    });
  });
});

describe("browser-extension sidepanel state helpers", () => {
  it("parses @mention queries and filters bots, channels, and pins", () => {
    expect(parseHomeQuery("@atlas summarize this page")).toEqual({
      raw: "@atlas summarize this page",
      mentionPrefix: "atlas",
      mentionMessage: "summarize this page",
    });
    expect(parseHomeQuery("ops")).toEqual({
      raw: "ops",
      mentionPrefix: null,
      mentionMessage: "",
    });

    const bots = [
      { id: "b1", name: "Atlas", title: "Researcher", avatarUrl: null, avatarHue: 215 },
      {
        id: "b2",
        name: "Hidden",
        title: "Secret",
        avatarUrl: null,
        avatarHue: 0,
        hiddenAt: "2026",
      },
    ];
    const channels = [
      {
        id: "c1",
        name: "ops",
        title: "Ops",
        archived: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        leadAgentId: "b1",
        members: [{ agentId: "b1" }],
        unreadCount: 0,
        activeTasks: 0,
        lastMessage: null,
      },
      {
        id: "c2",
        name: "old",
        title: "Old",
        archived: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        leadAgentId: null,
        members: [],
        unreadCount: 0,
        activeTasks: 0,
        lastMessage: null,
      },
    ];

    expect(filterBotsForQuery(bots, "@at hi").map((b) => b.id)).toEqual(["b1"]);
    expect(filterChannelsForQuery(channels, "@at hi")).toEqual([]);
    expect(filterChannelsForQuery(channels, "ops").map((c) => c.id)).toEqual(["c1"]);
    expect(
      resolvePinnedItems(
        [
          { kind: "agent", id: "b1" },
          { kind: "agent", id: "b2" },
          { kind: "channel", id: "c1" },
          { kind: "channel", id: "c2" },
        ],
        bots,
        channels,
      ).map((item) => (item.kind === "agent" ? item.bot.id : item.channel.id)),
    ).toEqual(["b1", "c1"]);
  });

  it("projects visible channel messages, active workers, open tasks, and outbox timers", () => {
    const page = {
      channel: {
        id: "c1",
        name: "ops",
        title: "",
        leadAgentId: "b1",
        members: [{ agentId: "b1" }],
      },
      messages: [
        {
          id: "m1",
          channelId: "c1",
          sequence: 1,
          author: { kind: "agent" as const, id: "b1", name: "Atlas" },
          taskId: "t1",
          superseded: false,
          message: { author: "assistant", text: "Internal note", itemType: "commentary" },
        },
        {
          id: "m2",
          channelId: "c1",
          sequence: 2,
          author: { kind: "agent" as const, id: "b1", name: "Atlas" },
          taskId: "t1",
          superseded: false,
          message: { author: "assistant", text: "Streaming answer", status: "streaming" },
        },
      ],
      tasks: [{ id: "t1", ownerAgentId: "b1", state: "running", error: null }],
      throughSequence: 2,
    };

    expect(visibleChannelMessages(page).map((m) => m.id)).toEqual(["m2"]);
    expect(
      activeChannelWorkerNames(page, [
        { id: "b1", name: "Atlas", title: "", avatarUrl: null, avatarHue: 215 },
      ]),
    ).toEqual(["Atlas"]);

    const tasks = openTasksForBot(
      [
        {
          id: "t-old",
          agentId: "b1",
          threadId: "th-1",
          title: "Older",
          state: "idle",
          outcome: "completed",
          activeTurnId: null,
          progress: null,
          error: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "t-new",
          agentId: "b1",
          threadId: "th-2",
          title: "Newer",
          state: "running",
          outcome: null,
          activeTurnId: "turn-1",
          progress: null,
          error: null,
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
        {
          id: "t-closed",
          agentId: "b1",
          threadId: "th-3",
          title: "Closed",
          state: "closed",
          outcome: "completed",
          activeTurnId: null,
          progress: null,
          error: null,
          createdAt: "2026-01-03T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        },
      ],
      "b1",
    );
    expect(tasks.map((t) => t.id)).toEqual(["t-new", "t-old"]);

    expect(
      formatOutboxCountdown(
        [
          {
            id: "p1",
            payload: SAMPLE_PAYLOAD,
            createdAt: SAMPLE_TIME,
            attempts: 1,
            nextAt: SAMPLE_TIME + 75_000,
            error: null,
            reachedAt: null,
          },
        ],
        SAMPLE_TIME,
      ),
    ).toBe("Next retry in 1:15");
    expect(formatOutboxAge(SAMPLE_TIME - 5 * 60_000, SAMPLE_TIME)).toBe("5m");
    expect(formatOutboxAge(SAMPLE_TIME - 3 * 60 * 60_000, SAMPLE_TIME)).toBe("3h");
  });
});

describe("browser-extension attachments", () => {
  it("validates image and file attachment limits, normalizes names, and formats sizes", () => {
    expect(normalizeAttachmentFileName("", "image/png")).toBe("image.png");
    expect(normalizeAttachmentFileName("", "application/pdf")).toBe("attachment.bin");
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(2048)).toBe("2.0 KB");
    expect(formatAttachmentSize(3 * 1024 * 1024)).toBe("3.0 MB");

    expect(
      validateComposerAttachment({ name: "shot.png", type: "image/png", size: 4096 }, 0),
    ).toEqual({
      ok: true,
      type: "image",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 4096,
    });

    expect(
      validateComposerAttachment({ name: "report.pdf", type: "application/pdf", size: 1200 }, 2),
    ).toEqual({
      ok: true,
      type: "file",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1200,
    });

    expect(
      validateComposerAttachment(
        { name: "huge.png", type: "image/png", size: MAX_IMAGE_ATTACHMENT_BYTES + 1 },
        0,
      ),
    ).toMatchObject({ ok: false });

    expect(
      validateComposerAttachment(
        { name: "huge.zip", type: "application/zip", size: MAX_FILE_ATTACHMENT_BYTES + 1 },
        0,
      ),
    ).toMatchObject({ ok: false });

    expect(
      validateComposerAttachment({ name: "empty.txt", type: "text/plain", size: 0 }, 0),
    ).toMatchObject({ ok: false });

    expect(
      validateComposerAttachment(
        { name: "extra.png", type: "image/png", size: 100 },
        MAX_COMPOSER_ATTACHMENTS,
      ),
    ).toMatchObject({ ok: false });

    expect(
      toChatAttachmentPayload({
        id: "att-1",
        type: "image",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 4096,
      }),
    ).toEqual({
      id: "att-1",
      type: "image",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 4096,
    });
    expect(
      toChatAttachmentPayload({
        id: null,
        type: "file",
        name: "pending.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
      }),
    ).toBeNull();
  });

  it("uploads composer attachments via attachments.createUploadUrl and POSTs bytes", async () => {
    expect(
      decodeAttachmentUploadUrlResponse({
        attachmentId: "pending-1",
        relativeUrl: "/api/attachments/upload/abc.sig",
        expiresAt: SAMPLE_TIME + 60_000,
      }),
    ).toMatchObject({ attachmentId: "pending-1" });
    expect(
      decodeAttachmentUploadUrlResponse({
        attachmentId: "pending-1",
        relativeUrl: "https://evil.example/upload",
        expiresAt: SAMPLE_TIME + 60_000,
      }),
    ).toBeNull();

    const rpcCalls: Array<{ tag: string; payload: unknown }> = [];
    const fetchCalls: Array<{ url: string; method: string; contentType: string | null }> = [];
    const blob = new Blob(["hello"], { type: "text/plain" });
    const file = Object.assign(blob, { name: "notes.txt" });
    const validated = validateComposerAttachment(
      { name: "notes.txt", type: "text/plain", size: 5 },
      0,
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const uploaded = await uploadComposerAttachment({
      file,
      validated,
      serverUrl: "http://localhost:3773/",
      rpcCall: async (tag, payload) => {
        rpcCalls.push({ tag, payload });
        return {
          attachmentId: "pending-notes-1",
          relativeUrl: "/api/attachments/upload/tok.sig",
          expiresAt: SAMPLE_TIME + 60_000,
        };
      },
      fetchImpl: (async (url, init) => {
        fetchCalls.push({
          url: String(url),
          method: init?.method ?? "GET",
          contentType: new Headers(init?.headers).get("content-type"),
        });
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });

    expect(rpcCalls).toEqual([
      {
        tag: "attachments.createUploadUrl",
        payload: {
          type: "file",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
        },
      },
    ]);
    expect(fetchCalls).toEqual([
      {
        url: "http://localhost:3773/api/attachments/upload/tok.sig",
        method: "POST",
        contentType: "text/plain",
      },
    ]);
    expect(uploaded).toEqual({
      type: "file",
      id: "pending-notes-1",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
    });
  });
});

describe("browser-extension create & settings RPC payloads", () => {
  it("builds and validates create-bot, update-bot, and create-channel payloads", () => {
    expect(
      buildCreateBotPayload({
        name: "  Atlas  ",
        title: "  Researcher ",
        duties: "Summarize papers",
        avatarHue: 215,
        runtimeMode: "full-access",
      }),
    ).toEqual({
      ok: true,
      payload: {
        name: "Atlas",
        title: "Researcher",
        duties: "Summarize papers",
        avatarHue: 215,
        runtimeMode: "full-access",
      },
    });
    expect(
      buildCreateBotPayload({
        name: "   ",
        title: "",
        duties: "",
        avatarHue: null,
        runtimeMode: "auto",
      }),
    ).toMatchObject({ ok: false });

    expect(
      buildUpdateBotPayload({
        botId: "bot-1",
        name: "Atlas v2",
        title: "Senior Researcher",
        avatarHue: 280,
        runtimeMode: "auto-accept-edits",
        access: "workspace",
        busyMessageMode: "steer",
        taskLimit: 2,
        fastMode: true,
      }),
    ).toEqual({
      ok: true,
      payload: {
        botId: "bot-1",
        name: "Atlas v2",
        title: "Senior Researcher",
        avatarHue: 280,
        runtimeMode: "auto-accept-edits",
        access: "workspace",
        busyMessageMode: "steer",
        taskLimit: 2,
        fastMode: true,
      },
    });

    expect(
      buildCreateChannelPayload({
        name: "  ops-room ",
        title: "Operations",
        instructions: "Coordinate alerts",
        memberIds: ["bot-1", "bot-2", "bot-1"],
        leadAgentId: "bot-99",
      }),
    ).toEqual({
      ok: true,
      payload: {
        draft: {
          name: "ops-room",
          title: "Operations",
          instructions: "Coordinate alerts",
          members: [{ agentId: "bot-1" }, { agentId: "bot-2" }],
          leadAgentId: "bot-1",
        },
      },
    });
    expect(
      buildCreateChannelPayload({
        name: "empty",
        title: "",
        instructions: "",
        memberIds: [],
        leadAgentId: null,
      }),
    ).toMatchObject({ ok: false });

    const decoded = decodeBotList({
      bots: [
        {
          id: "bot-1",
          name: "Atlas",
          title: "Researcher",
          avatarUrl: null,
          avatarHue: 215,
          runtimeMode: "auto",
          access: "workspace",
          taskLimit: 3,
          busyMessageMode: "queue",
          fastMode: true,
        },
      ],
    });
    expect(decoded[0]).toMatchObject({
      runtimeMode: "auto",
      access: "workspace",
      taskLimit: 3,
      busyMessageMode: "queue",
      fastMode: true,
    });
  });
});

describe("browser-extension external sign-in validation", () => {
  it("validates externally_connectable origins, ping, and signIn payloads", () => {
    expect(extractSenderOrigin({ url: "https://app.t3.codes/settings" })).toBe(
      "https://app.t3.codes",
    );
    expect(extractSenderOrigin({ url: "chrome-extension://abcdef/popup.html" })).toBe("");
    expect(isTrustedWebOrigin("https://app.t3.codes")).toBe(true);
    expect(isTrustedWebOrigin("https://staging.t3.codes")).toBe(true);
    expect(isTrustedWebOrigin("http://app.t3.codes")).toBe(false);
    expect(isLoopbackOrigin("http://localhost:5173")).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:3773")).toBe(true);

    // Trusted web origin can pair with any valid Bud Code server URL.
    expect(isAllowedExternalSignInOrigin("https://app.t3.codes", "https://my-box.ts.net")).toBe(
      true,
    );
    // Loopback web dev server can pair with loopback API server on a different port.
    expect(isAllowedExternalSignInOrigin("http://localhost:5173", "http://127.0.0.1:3773")).toBe(
      true,
    );
    // Loopback page cannot pair a remote server.
    expect(
      isAllowedExternalSignInOrigin("http://localhost:5173", "https://remote.example.com"),
    ).toBe(false);
    // Unrelated third-party origin cannot pair another host.
    expect(isAllowedExternalSignInOrigin("https://evil.example", "http://localhost:3773")).toBe(
      false,
    );

    expect(
      decodeExternalExtensionRequest(
        { type: EXTERNAL_PING_TYPE },
        { origin: "https://app.t3.codes" },
      ),
    ).toEqual({
      ok: true,
      request: { type: EXTERNAL_PING_TYPE, senderOrigin: "https://app.t3.codes" },
    });

    expect(
      decodeExternalExtensionRequest(
        {
          type: EXTERNAL_SIGN_IN_TYPE,
          serverUrl: "http://127.0.0.1:3773/",
          authToken: "t3_session_abc123",
          sharingEnabled: true,
        },
        { origin: "http://localhost:5173" },
      ),
    ).toEqual({
      ok: true,
      request: {
        type: EXTERNAL_SIGN_IN_TYPE,
        senderOrigin: "http://localhost:5173",
        serverUrl: "http://127.0.0.1:3773",
        authToken: "t3_session_abc123",
        sharingEnabled: true,
      },
    });

    // Rejects whitespace in token, untrusted sender, and unknown message types.
    expect(
      decodeExternalExtensionRequest(
        {
          type: EXTERNAL_SIGN_IN_TYPE,
          serverUrl: "http://127.0.0.1:3773",
          authToken: "bad token with spaces",
        },
        { origin: "http://localhost:5173" },
      ),
    ).toMatchObject({ ok: false });

    expect(
      decodeExternalExtensionRequest(
        {
          type: EXTERNAL_SIGN_IN_TYPE,
          serverUrl: "https://my-host.ts.net",
          authToken: "t3_token",
        },
        { origin: "https://evil.example" },
      ),
    ).toMatchObject({ ok: false });

    expect(
      decodeExternalExtensionRequest({ type: "unknown.type" }, { origin: "https://app.t3.codes" }),
    ).toMatchObject({ ok: false });
  });

  it("persists and expires pending external sign-in approvals in storage", async () => {
    const store: Record<string, unknown> = {};
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (entries: Record<string, unknown>) => {
            Object.assign(store, entries);
          },
          remove: async (key: string) => {
            delete store[key];
          },
        },
      },
    };
    try {
      const pending = {
        senderOrigin: "https://app.t3.codes",
        serverUrl: "https://my-host.ts.net",
        authToken: "t3_tok_1",
        sharingEnabled: true,
        receivedAt: SAMPLE_TIME,
      };
      await writePendingExternalSignIn(pending);
      await expect(readPendingExternalSignIn(SAMPLE_TIME + 60_000)).resolves.toEqual(pending);
      // Expires after 10 minutes.
      await expect(readPendingExternalSignIn(SAMPLE_TIME + 11 * 60_000)).resolves.toBeNull();
      await writePendingExternalSignIn(pending);
      await clearPendingExternalSignIn();
      await expect(readPendingExternalSignIn(SAMPLE_TIME)).resolves.toBeNull();
    } finally {
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome;
      } else {
        (globalThis as { chrome?: unknown }).chrome = originalChrome;
      }
    }
  });
});

describe("browser-extension voice dictation & offscreen audio", () => {
  it("encodes 16 kHz mono PCM, level meters, transcripts, and T3 /api/voice/transcribe frames", () => {
    expect(formatDictationDuration(0)).toBe("0:00");
    expect(formatDictationDuration(65)).toBe("1:05");
    expect(formatDictationDuration(-4)).toBe("0:00");

    expect(appendVoiceTranscript("", "  Hello world  ")).toBe("Hello world");
    expect(appendVoiceTranscript("Draft", "more text")).toBe("Draft more text");
    expect(appendVoiceTranscript("Draft\n", "next line")).toBe("Draft\nnext line");
    expect(appendVoiceTranscript("Keep", "   ")).toBe("Keep");

    expect(computeAudioLevel([])).toBe(0);
    expect(computeAudioLevel([0, 0, 0, 0])).toBe(0);
    expect(computeAudioLevel([0.5, -0.5, 0.5, -0.5])).toBeGreaterThan(0.5);
    expect(computeAudioLevel([1, -1])).toBeLessThanOrEqual(1);

    // Resample 48 kHz -> 16 kHz (3:1 downsampling) and verify base64 + float32 conversion.
    const input48k = new Float32Array(48);
    input48k.fill(0.5);
    const pcm16 = resampleMonoTo16kPcm16(input48k, 48_000);
    expect(pcm16.byteLength).toBe(16 * 2);
    const roundtripped = decodeBase64ToBytes(encodeBytesToBase64(pcm16));
    expect(Array.from(roundtripped)).toEqual(Array.from(pcm16));

    const float32Bytes = pcm16ToFloat32Bytes(pcm16);
    expect(float32Bytes.byteLength).toBe(16 * 4);
    const body = encodeVoiceTranscribeBody(float32Bytes);
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const metaLen = view.getUint32(0, true);
    const decodedMeta = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + metaLen)));
    expect(decodedMeta).toEqual(DEFAULT_DICTATION_TRANSCRIPTION_OPTIONS);
    expect(body.byteLength).toBe(4 + metaLen + float32Bytes.byteLength);
  });

  it("decodes dictation messages/events and posts audio to /api/voice/transcribe", async () => {
    expect(
      decodeDictationRequest({ kind: DICTATION_MESSAGE, action: "start" }, DICTATION_MESSAGE),
    ).toEqual({ kind: DICTATION_MESSAGE, action: "start" });
    expect(
      decodeDictationRequest(
        { kind: DICTATION_OFFSCREEN_MESSAGE, action: "stop" },
        DICTATION_OFFSCREEN_MESSAGE,
      ),
    ).toEqual({ kind: DICTATION_OFFSCREEN_MESSAGE, action: "stop" });
    expect(
      decodeDictationRequest({ kind: DICTATION_MESSAGE, action: "invalid" }, DICTATION_MESSAGE),
    ).toBeNull();

    expect(
      decodeDictationEvent({
        kind: DICTATION_EVENT_MESSAGE,
        event: "level",
        level: 1.5,
        seconds: 4.9,
      }),
    ).toEqual({
      kind: DICTATION_EVENT_MESSAGE,
      event: "level",
      level: 1,
      seconds: 4,
    });
    expect(decodeDictationEvent({ kind: DICTATION_EVENT_MESSAGE, event: "max-duration" })).toEqual({
      kind: DICTATION_EVENT_MESSAGE,
      event: "max-duration",
    });
    expect(decodeDictationStopResponse({ ok: true, text: "ship it" })).toEqual({
      ok: true,
      text: "ship it",
    });

    const pcm16 = resampleMonoTo16kPcm16(new Float32Array([0.25, -0.25, 0.25, -0.25]), 16_000);
    const captured: { url: string; auth: string | null; contentType: string | null } = {
      url: "",
      auth: null,
      contentType: null,
    };
    const okResult = await transcribePcm16OnServer({
      serverUrl: "http://localhost:3773/",
      authToken: "t3_token_123",
      pcm16,
      fetchImpl: (async (url, init) => {
        captured.url = String(url);
        const headers = new Headers(init?.headers);
        captured.auth = headers.get("authorization");
        captured.contentType = headers.get("content-type");
        return new Response(JSON.stringify({ text: "  deploy staging now  " }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    expect(okResult).toEqual({ ok: true, text: "deploy staging now" });
    expect(captured).toEqual({
      url: "http://localhost:3773/api/voice/transcribe",
      auth: "Bearer t3_token_123",
      contentType: "application/octet-stream",
    });

    // Server speech unavailable maps to code: "unavailable" so Web Speech fallback can activate.
    const unavailableResult = await transcribePcm16OnServer({
      serverUrl: "http://localhost:3773",
      authToken: "t3_token_123",
      pcm16,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ code: "speech_unavailable", message: "No local model" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    });
    expect(unavailableResult).toEqual({
      ok: false,
      code: "unavailable",
      error: "No local model",
    });
  });

  it("runs Web Speech API fallback cleanly across transcript, error, and cancel flows", () => {
    const instances: FakeRecognition[] = [];
    class FakeRecognition implements SpeechRecognitionLike {
      continuous = false;
      interimResults = false;
      lang = "";
      onresult: ((event: SpeechRecognitionEventLike) => void) | null = null;
      onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
      onend: (() => void) | null = null;
      started = false;
      stopped = false;
      aborted = false;

      constructor() {
        instances.push(this);
      }
      start(): void {
        this.started = true;
      }
      stop(): void {
        this.stopped = true;
        this.onend?.();
      }
      abort(): void {
        this.aborted = true;
      }
    }

    expect(getWebSpeechRecognitionCtor({ webkitSpeechRecognition: FakeRecognition })).toBe(
      FakeRecognition,
    );
    expect(getWebSpeechRecognitionCtor({})).toBeNull();

    const transcripts: string[] = [];
    const errors: Array<{ code: string; message: string }> = [];
    let ended = 0;

    const session = startWebSpeechDictation({
      ctor: FakeRecognition,
      lang: "en-US",
      onTranscript: (text) => transcripts.push(text),
      onError: (code, message) => errors.push({ code, message }),
      onEnd: () => {
        ended += 1;
      },
    });
    const first = instances.at(-1);
    expect(first?.started).toBe(true);
    first?.onresult?.({
      resultIndex: 0,
      results: [
        { isFinal: true, 0: { transcript: "Hello" } },
        { isFinal: false, 0: { transcript: "world" } },
      ],
    });
    session.stop();
    expect(transcripts).toEqual(["Hello world"]);
    expect(errors).toEqual([]);
    expect(ended).toBe(1);

    // Cancel must abort without emitting transcript or error callbacks.
    const cancelled = startWebSpeechDictation({
      ctor: FakeRecognition,
      onTranscript: (text) => transcripts.push(text),
      onError: (code, message) => errors.push({ code, message }),
      onEnd: () => {
        ended += 1;
      },
    });
    cancelled.cancel();
    expect(instances.at(-1)?.aborted).toBe(true);
    expect(transcripts).toEqual(["Hello world"]);
    expect(ended).toBe(1);
  });
});

describe("browser-extension OpenBot 1:1 parity (manifest, popout, icon animations, i18n, multi-server)", () => {
  it("tightens manifest host_permissions, uses optional_host_permissions, and removes default_popup", () => {
    const manifest = buildExtensionManifest(false);
    expect(manifest.host_permissions).not.toContain("https://*/*");
    expect(manifest.host_permissions).not.toContain("http://*/*");
    expect(manifest.host_permissions).toContain("https://app.t3.codes/*");
    expect(manifest.host_permissions).toContain("https://x.com/*");
    expect(manifest.host_permissions).toContain("https://twitter.com/*");
    expect(manifest.optional_host_permissions).toEqual(["https://*/*", "http://*/*"]);
    expect("default_popup" in manifest.action).toBe(false);
    expect(manifest.side_panel.default_path).toBe("sidepanel.html");
  });

  it("manages runtime host permissions and classifies access vs network connection blocks", async () => {
    expect(originMatchPattern("https://my-box.ts.net:3773/chat")).toBe(
      "https://my-box.ts.net:3773/*",
    );
    expect(hostFromUrl("https://my-box.ts.net:3773/chat")).toBe("my-box.ts.net:3773");

    const grantedOrigins = new Set<string>();
    const requestedOrigins: string[] = [];
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      permissions: {
        contains: async ({ origins }: { origins?: string[] }) =>
          (origins ?? []).every((o) => grantedOrigins.has(o)),
        request: async ({ origins }: { origins?: string[] }) => {
          for (const o of origins ?? []) {
            requestedOrigins.push(o);
            grantedOrigins.add(o);
          }
          return true;
        },
      },
    };
    try {
      const url = "https://remote.example.com:3773";
      await expect(hasHostPermission(url)).resolves.toBe(false);
      await expect(classifyConnectionBlock(url, "Failed to fetch")).resolves.toBe("access");
      const blockedProbe = await probeServerConnection(url, "tok");
      expect(blockedProbe.ok).toBe(false);
      if (!blockedProbe.ok) {
        expect(blockedProbe.error.block).toBe("access");
      }

      await expect(requestHostPermission(url)).resolves.toBe(true);
      expect(requestedOrigins).toEqual(["https://remote.example.com:3773/*"]);
      await expect(hasHostPermission(url)).resolves.toBe(true);
      await expect(classifyConnectionBlock(url, "TypeError: Failed to fetch")).resolves.toBe(
        "network",
      );
      const okProbe = await probeServerConnection(
        url,
        "tok",
        async () => new Response("{}", { status: 200 }),
      );
      expect(okProbe).toEqual({ ok: true });
    } finally {
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome;
      } else {
        (globalThis as { chrome?: unknown }).chrome = originalChrome;
      }
    }
  });

  it("opens popout panel window on non-normal windows and disables sidePanel on popup tabs", async () => {
    resetPanelWindowStateForTests();
    const createdWindows: Array<Record<string, unknown>> = [];
    const focusedWindows: number[] = [];
    const sidePanelOptions: Array<Record<string, unknown>> = [];
    const openSidePanelCalls: Array<Record<string, unknown>> = [];
    let notifySidePanelOpen: (() => void) | null = null;
    const sidePanelOpened = new Promise<void>((resolve) => {
      notifySidePanelOpen = resolve;
    });
    let existingPopupTab = false;
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        getURL: (path: string) => `chrome-extension://test-id/${path}`,
      },
      windows: {
        WINDOW_ID_NONE: -1,
        get: async (id: number) => ({
          id,
          focused: true,
          type: id === 2 ? "popup" : "normal",
        }),
        getLastFocused: async () => ({ id: 2, focused: true, type: "popup" }),
        create: async (data: Record<string, unknown>) => {
          createdWindows.push(data);
          existingPopupTab = true;
          return { id: 99, focused: true, type: "popup" };
        },
        update: async (id: number) => {
          focusedWindows.push(id);
          return { id, focused: true, type: "popup" };
        },
      },
      tabs: {
        query: async () => (existingPopupTab ? [{ id: 10, windowId: 2, active: true }] : []),
      },
      sidePanel: {
        setOptions: async (opts: Record<string, unknown>) => {
          sidePanelOptions.push(opts);
        },
        getOptions: async () => ({ enabled: false }),
        open: async (opts: Record<string, unknown>) => {
          openSidePanelCalls.push(opts);
          notifySidePanelOpen?.();
        },
      },
    };
    try {
      await fitPanelToTab(7, 2);
      expect(sidePanelOptions).toEqual([{ tabId: 7, enabled: false }]);

      await openPanelWindow();
      expect(createdWindows).toEqual([
        {
          url: `chrome-extension://test-id/${PANEL_PAGE}`,
          type: "popup",
          focused: true,
          ...PANEL_WINDOW_SIZE,
        },
      ]);

      // Second call focuses existing popout window instead of creating another.
      await openPanelWindow();
      expect(createdWindows).toHaveLength(1);
      expect(focusedWindows).toEqual([2]);

      openPanel(1);
      await sidePanelOpened;
      expect(openSidePanelCalls).toEqual([{ windowId: 1 }]);
    } finally {
      resetPanelWindowStateForTests();
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome;
      } else {
        (globalThis as { chrome?: unknown }).chrome = originalChrome;
      }
    }
  });

  it("persists and syncs icon-animations preference matching OpenBot", async () => {
    const store: Record<string, unknown> = { [ICON_ANIMATIONS_KEY]: false };
    const storageListeners = new Set<
      (changes: Record<string, { newValue?: unknown }>, area: string) => void
    >();
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (entries: Record<string, unknown>) => {
            Object.assign(store, entries);
          },
        },
        onChanged: {
          addListener: (
            fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
          ) => storageListeners.add(fn),
          removeListener: (
            fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
          ) => storageListeners.delete(fn),
        },
      },
    };
    try {
      let notifySynced: (() => void) | null = null;
      const synced = new Promise<void>((resolve) => {
        notifySynced = resolve;
      });
      const stopChange = onIconAnimationsChange(() => notifySynced?.());
      const stop = syncIconAnimations();
      await synced;
      stopChange();
      expect(getIconAnimations()).toBe(false);

      setIconAnimations(true);
      expect(getIconAnimations()).toBe(true);
      expect(store[ICON_ANIMATIONS_KEY]).toBe(true);

      for (const listener of storageListeners) {
        listener({ [ICON_ANIMATIONS_KEY]: { newValue: false } }, "local");
      }
      expect(getIconAnimations()).toBe(false);
      stop();
    } finally {
      setIconAnimations(true);
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome;
      } else {
        (globalThis as { chrome?: unknown }).chrome = originalChrome;
      }
    }
  });

  it("loads all 18 locales with complete real translations and RTL detection", async () => {
    expect(SUPPORTED_LOCALES).toHaveLength(18);
    expect(LOCALE_OPTIONS).toHaveLength(19);
    expect(localeDirection("ar")).toBe("rtl");
    expect(localeDirection("he")).toBe("rtl");
    expect(localeDirection("en")).toBe("ltr");
    expect(resolveExtensionLocale("system", ["zh-TW", "en-US"])).toBe("zh-Hant");
    expect(resolveExtensionLocale("system", ["pt-PT"])).toBe("pt-BR");
    expect(resolveExtensionLocale("system", ["sv-SE"])).toBe("sv");
    expect(resolveExtensionLocale("system", ["unknown"])).toBe("en");

    const enKeys = Object.keys(enMessages) as Array<keyof typeof enMessages>;
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = await loadLocaleCatalog(locale);
      for (const key of enKeys) {
        expect(typeof catalog[key]).toBe("string");
        expect(catalog[key].trim().length).toBeGreaterThan(0);
      }
      if (locale !== "en") {
        expect(catalog["signIn.title"]).not.toBe(enMessages["signIn.title"]);
        expect(catalog["settings.iconAnimationsTitle"]).not.toBe(
          enMessages["settings.iconAnimationsTitle"],
        );
      }
    }

    await applyLocalePreference("ja");
    expect(t("common.settings")).toBe("設定");
    expect(t("server.connectingTo", { server: "Mac" })).toBe("Mac に接続中…");
    await applyLocalePreference("en");
  });

  it("persists multiple saved servers, migrates legacy config, switches, signs out, and removes servers", async () => {
    const store: Record<string, unknown> = {
      [CONFIG_KEY]: {
        serverUrl: "http://localhost:3773",
        authToken: "tok-local",
        sessionId: "chrome-1",
        sharingEnabled: true,
        xAgentId: "",
      },
    };
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            if (Array.isArray(keys)) {
              return Object.fromEntries(keys.map((k) => [k, store[k]]));
            }
            return { [keys]: store[keys] };
          },
          set: async (entries: Record<string, unknown>) => {
            Object.assign(store, entries);
          },
          remove: async (keys: string | string[]) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) {
              delete store[k];
            }
          },
        },
      },
    };
    try {
      // Migrates legacy CONFIG_KEY into saved servers.
      const migrated = await readSavedServers();
      expect(migrated).toHaveLength(1);
      expect(migrated[0]?.serverUrl).toBe("http://localhost:3773");
      const firstId = migrated[0]!.id;
      await expect(readActiveServerId()).resolves.toBe(firstId);

      // Add a second remote server.
      const added = await upsertSavedServer({
        name: "Work Box",
        serverUrl: "https://work.example.ts.net/",
        authToken: "tok-work",
      });
      expect(added?.servers).toHaveLength(2);
      expect(added?.server.name).toBe("Work Box");
      expect((await readConfig()).serverUrl).toBe("https://work.example.ts.net");

      // Switch back to the first server.
      const switched = await selectSavedServer(firstId);
      expect(switched?.serverUrl).toBe("http://localhost:3773");
      expect((await readConfig()).authToken).toBe("tok-local");

      // Sign out of first server keeps it in the list with empty authToken.
      await signOutSavedServer(firstId);
      const afterSignOut = await readSavedServers();
      expect(afterSignOut.find((s) => s.id === firstId)?.authToken).toBe("");
      expect((await readConfig()).authToken).toBe("");

      // Removing first server falls back to the signed-in Work Box server.
      const removed = await removeSavedServer(firstId);
      expect(removed.servers).toHaveLength(1);
      expect(removed.activeServer?.name).toBe("Work Box");
      expect((await readConfig()).serverUrl).toBe("https://work.example.ts.net");
    } finally {
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome;
      } else {
        (globalThis as { chrome?: unknown }).chrome = originalChrome;
      }
    }
  });
});
