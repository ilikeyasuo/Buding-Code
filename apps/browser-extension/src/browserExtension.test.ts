import { describe, expect, it } from "vite-plus/test";
import { X_AGENT_LISTING_ID } from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
import { decodeCommand, decodePendingCommand } from "./protocol.ts";
import {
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
        pins: [
          { kind: "bot", id: "bot-x" },
          { kind: "channel", id: "ch-1" },
        ],
      }),
    ).toEqual([
      { kind: "agent", id: "bot-x" },
      { kind: "channel", id: "ch-1" },
    ]);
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
