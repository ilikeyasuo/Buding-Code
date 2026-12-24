import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it } from "vite-plus/test";

import {
  computeMachineAlert,
  computeStorageAlert,
  selectSidebarAlertCard,
} from "../../sidebar/SidebarAlertCards";
import {
  CHAT_VISUAL_MESSAGE,
  CHAT_VISUAL_OPEN_LINK,
  CHAT_VISUAL_REQUEST_DISPLAY_MODE,
  CHAT_VISUAL_SELECTION_CHANGED,
  CHAT_VISUAL_SIZE_CHANGED,
  CHAT_VISUAL_UPDATE_MODEL_CONTEXT,
  parseChatVisualBridgeMessage,
} from "./ChatVisualReply";
import { isComparisonTable } from "./ComparisonTable";
import { formatHealthTypeLabel } from "./HealthRequestCard";
import { mediaRatioValue } from "./InlineMediaCards";
import {
  AGENT_REQUEST_WINDOW_MS,
  agentAskedHere,
  clearAgentRequests,
  noteAgentRequest,
} from "./agentRequests";
import {
  filterDedupedPrompts,
  isPromptSuppressed,
  markPromptPresented,
  markPromptSubmitted,
  useAnsweredPromptsStore,
} from "./answeredPrompts";
import {
  extractOpenBotCardsFromToolResults,
  normalizeOpenBotCardPayload,
  parseOpenBotChartPayload,
  parseOpenBotMessageCards,
  parseOpenBotToolResultCards,
} from "./parseOpenBotChatCards";
import { keptSpaces } from "./selectionCopy";

describe("parseOpenBotMessageCards", () => {
  it("leaves plain markdown untouched with zero cards", () => {
    const input =
      "Hello! Here is some regular **markdown** with `inline code`.\n\n```ts\nconst x = 1;\n```";
    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.cards).toEqual([]);
    expect(parsed.text).toBe(input);
  });

  it("extracts fenced openbot-card JSON payloads and strips the raw fence", () => {
    const input = [
      "I created your routine.",
      "",
      "```openbot-card",
      JSON.stringify({
        kind: "routine",
        action: "created",
        routineId: "rtn-1",
        routineName: "Morning digest",
        scheduleLabel: "Weekdays at 9:00 AM",
        timezone: "UTC",
        active: true,
      }),
      "```",
      "",
      "Let me know if you want to adjust it.",
    ].join("\n");

    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.text).toBe("I created your routine.\n\nLet me know if you want to adjust it.");
    expect(parsed.cards).toEqual([
      {
        kind: "routine",
        action: "created",
        routineId: "rtn-1",
        routineName: "Morning digest",
        scheduleLabel: "Weekdays at 9:00 AM",
        timezone: "UTC",
        active: true,
      },
    ]);
  });

  it("extracts html_preview and html-render fenced blocks as chat-visual cards", () => {
    const input = [
      "Here is the chart:",
      "```html_preview",
      "<html><head><title>Sales Q4</title></head><body><h1>$42k</h1></body></html>",
      "```",
    ].join("\n");

    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.text).toBe("Here is the chart:");
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0]).toEqual({
      kind: "chat-visual",
      title: "Sales Q4",
      html: "<html><head><title>Sales Q4</title></head><body><h1>$42k</h1></body></html>",
    });
  });

  it("extracts structured HTML comment card markers", () => {
    const input =
      'Open settings here: <!-- openbot-card:{"kind":"setting-link","settingId":"browser"} -->';
    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.text).toBe("Open settings here:");
    expect(parsed.cards).toEqual([
      {
        kind: "setting-link",
        settingId: "browser",
      },
    ]);
  });

  it("parses openbot-chart JSON blocks and OpenBot tabular chart DSL fences", () => {
    const jsonFence = [
      "Revenue trend:",
      "```openbot-chart",
      JSON.stringify({
        type: "line",
        title: "MRR Growth",
        unit: "USD",
        data: [
          { month: "Jan", mrr: 12000 },
          { month: "Feb", mrr: 15500 },
        ],
      }),
      "```",
    ].join("\n");

    const parsedJson = parseOpenBotMessageCards(jsonFence);
    expect(parsedJson.text).toBe("Revenue trend:");
    expect(parsedJson.cards).toHaveLength(1);
    expect(parsedJson.cards[0]).toMatchObject({
      kind: "chart",
      title: "MRR Growth",
      chartType: "line",
    });

    const dslFence = [
      "Breakdown:",
      "```chart",
      "type: pie",
      "title: Traffic Sources",
      "unit: %",
      "Source,Share",
      "Organic,55",
      "Direct,30",
      "Referral,15",
      "```",
    ].join("\n");

    const parsedDsl = parseOpenBotMessageCards(dslFence);
    expect(parsedDsl.text).toBe("Breakdown:");
    expect(parsedDsl.cards).toHaveLength(1);
    expect(parsedDsl.cards[0]).toEqual({
      kind: "chart",
      title: "Traffic Sources",
      chartType: "pie",
      payload: {
        kind: "spec",
        spec: {
          type: "pie",
          title: "Traffic Sources",
          unit: "%",
          stacked: false,
          horizontal: false,
          columns: ["Source", "Share"],
          rows: [
            ["Organic", 55],
            ["Direct", 30],
            ["Referral", 15],
          ],
        },
      },
    });
  });

  it("parses extended chart JSON payloads (composed, sparkline, ring, radial-bar, sunburst)", () => {
    expect(
      parseOpenBotChartPayload({
        type: "composed",
        title: "Orders vs Conversion",
        x: "day",
        series: [
          { key: "orders", label: "Orders", kind: "bar" },
          { key: "rate", label: "Rate", kind: "line" },
        ],
        data: [
          { day: "Mon", orders: 42, rate: 3.1 },
          { day: "Tue", orders: 58, rate: 3.8 },
        ],
      }),
    ).toMatchObject({ kind: "chart", chartType: "composed" });

    expect(
      parseOpenBotChartPayload({
        type: "sparkline",
        title: "Latency",
        variant: "area",
        values: [12, 18, 15, 22, 19],
      }),
    ).toMatchObject({ kind: "chart", chartType: "sparkline" });

    expect(
      parseOpenBotChartPayload({
        type: "ring",
        title: "Daily Goals",
        entries: [{ label: "Move", value: 420, max: 600 }],
      }),
    ).toMatchObject({ kind: "chart", chartType: "ring" });

    expect(
      parseOpenBotChartPayload({
        type: "sunburst",
        title: "Disk Usage",
        root: {
          label: "Root",
          children: [
            { label: "Apps", value: 60 },
            { label: "Data", value: 40 },
          ],
        },
      }),
    ).toMatchObject({ kind: "chart", chartType: "sunburst" });

    // Unknown chart type must not silently fall back.
    expect(parseOpenBotChartPayload({ type: "unsupported-chart", data: [{ a: 1 }] })).toBeNull();
  });

  it("normalizes every supported card kind including secret, health, instructions, meet, trace, and media", () => {
    expect(
      normalizeOpenBotCardPayload({
        kind: "skill-suggestion",
        action: "create",
        skillName: "Release Checklist",
        question: "Save this release checklist as a skill?",
      }),
    ).toMatchObject({ kind: "skill-suggestion", action: "create", skillName: "Release Checklist" });

    expect(
      normalizeOpenBotCardPayload({
        kind: "marketplace-suggestion",
        itemKind: "agent",
        appId: "research-bot",
        name: "Research Bot",
        description: "Deep web research assistant",
      }),
    ).toMatchObject({ kind: "marketplace-suggestion", itemKind: "agent", appId: "research-bot" });

    expect(
      normalizeOpenBotCardPayload({
        kind: "routine-webhook",
        action: "created",
        routineId: "wh-1",
        routineName: "GitHub Deploy Hook",
        url: "https://hooks.example.com/wh-1",
        secret: "sec_123",
        eventType: "deployment",
      }),
    ).toMatchObject({
      kind: "routine-webhook",
      routineId: "wh-1",
      url: "https://hooks.example.com/wh-1",
      secret: "sec_123",
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "dashboard-page",
        action: "published",
        pageId: "pg-1",
        title: "Ops Overview",
        publicUrl: "https://pages.example.com/ops",
        protected: true,
      }),
    ).toMatchObject({
      kind: "dashboard-page",
      action: "published",
      pageId: "pg-1",
      protected: true,
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "media-approval",
        mediaKind: "image",
        prompt: "Render hero banner",
        model: "flux-pro",
        costCredits: 5,
      }),
    ).toMatchObject({
      kind: "media-approval",
      mediaKind: "image",
      costCredits: 5,
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "server-install",
        name: "prod-eu-1",
        command: "curl -fsSL https://openbot.run/install.sh | sh",
        step: "waiting",
      }),
    ).toMatchObject({
      kind: "server-install",
      name: "prod-eu-1",
      step: "waiting",
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "google-apps-stop",
        stop: "limit",
        app: "gmail",
        message: "Monthly Gmail call cap reached.",
        limitCredits: 50,
        callsUsed: 500,
        allowance: 500,
      }),
    ).toMatchObject({
      kind: "google-apps-stop",
      stop: "limit",
      app: "gmail",
      limitCredits: 50,
      callsUsed: 500,
      allowance: 500,
    });

    for (const app of ["docs", "sheets", "slides"] as const) {
      expect(
        normalizeOpenBotCardPayload({
          kind: "google-apps-stop",
          stop: "limit",
          app,
        }),
      ).toMatchObject({ kind: "google-apps-stop", stop: "limit", app });
    }

    // Global rule: preserve raw unknown enums and leave missing optional enums unset.
    expect(
      normalizeOpenBotCardPayload({
        kind: "skill-suggestion",
        action: "archive",
        skillName: "Old Skill",
        question: "Archive it?",
      }),
    ).toMatchObject({ kind: "skill-suggestion", action: "archive" });
    expect(
      normalizeOpenBotCardPayload({
        kind: "server-install",
        name: "edge-2",
        step: "provisioning",
      }),
    ).toMatchObject({ kind: "server-install", name: "edge-2", step: "provisioning" });

    expect(
      normalizeOpenBotCardPayload({
        kind: "browser-secret",
        requestId: "sec-req-1",
        method: "authenticator",
        origin: "https://github.com",
        digits: 6,
      }),
    ).toEqual({
      kind: "browser-secret",
      requestId: "sec-req-1",
      method: "authenticator",
      origin: "https://github.com",
      digits: 6,
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "health-request",
        requestId: "hlth-1",
        title: "Read sleep & steps",
        action: "read",
        types: ["steps", "sleep", "customBiometric"],
        status: "pending",
      }),
    ).toEqual({
      kind: "health-request",
      requestId: "hlth-1",
      title: "Read sleep & steps",
      action: "read",
      types: ["steps", "sleep", "customBiometric"],
      status: "pending",
    });
    // Verify unmapped health enum displays raw text per global rule.
    expect(formatHealthTypeLabel("steps")).toBe("Steps");
    expect(formatHealthTypeLabel("customBiometric")).toBe("customBiometric");

    expect(
      normalizeOpenBotCardPayload({
        kind: "instructions-change",
        agentId: "bot-1",
        filePath: "AGENTS.md",
        summary: "Add release checklist rule",
        before: "# Rules\n- Be concise",
        after: "# Rules\n- Be concise\n- Verify changelog",
        status: "proposed",
      }),
    ).toMatchObject({
      kind: "instructions-change",
      filePath: "AGENTS.md",
      status: "proposed",
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "meet-transcript",
        callId: "meet-42",
        title: "Weekly Sync",
        phase: "live",
        notes: "Agreed to ship Friday.",
        lines: [{ id: "l1", speaker: "Alice", text: "Let's launch Friday", time: "10:02:14" }],
      }),
    ).toMatchObject({
      kind: "meet-transcript",
      callId: "meet-42",
      phase: "live",
      lines: [{ id: "l1", speaker: "Alice", text: "Let's launch Friday", time: "10:02:14" }],
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "trace-waterfall",
        title: "Turn #3 Trace",
        spans: [
          {
            id: "s1",
            parentId: null,
            name: "claude-sonnet",
            kind: "model",
            start: 0,
            end: 820,
            tokens: 1200,
            costUsd: 0.004,
          },
          {
            id: "s2",
            parentId: "s1",
            name: "search_web",
            kind: "tool",
            start: 140,
            end: 510,
            icon: "web",
          },
        ],
      }),
    ).toMatchObject({
      kind: "trace-waterfall",
      title: "Turn #3 Trace",
      spans: expect.arrayContaining([expect.objectContaining({ id: "s1" })]),
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "inline-media",
        mediaKind: "audio",
        title: "Voice note",
        src: "https://cdn.example.com/note.mp3",
        durationSeconds: 18,
      }),
    ).toEqual({
      kind: "inline-media",
      mediaKind: "audio",
      title: "Voice note",
      src: "https://cdn.example.com/note.mp3",
      durationSeconds: 18,
    });
  });

  it("extracts cards directly from structured tool results without markdown fences", () => {
    const cards = extractOpenBotCardsFromToolResults([
      {
        chart: {
          type: "gauge",
          title: "SLO Health",
          value: 99.4,
          max: 100,
          unit: "%",
        },
      },
      {
        secretRequest: {
          requestId: "req-9",
          method: "password",
          origin: "https://console.example.com",
        },
      },
      {
        healthRequest: {
          action: "write",
          types: ["water"],
          status: "pending",
        },
      },
      {
        instructionsChange: {
          before: "old",
          after: "new",
        },
      },
      {
        meet: {
          phase: "ended",
          lines: [{ speaker: "Bob", text: "Thanks!" }],
        },
      },
      {
        trace: {
          spans: [{ id: "1", parentId: null, name: "tool", kind: "tool", start: 0, end: 120 }],
        },
      },
      {
        media: {
          mediaKind: "image",
          status: "completed",
          src: "https://cdn.example.com/gen.png",
        },
      },
    ]);

    expect(cards.map((c) => c.kind)).toEqual([
      "chart",
      "browser-secret",
      "health-request",
      "instructions-change",
      "meet-transcript",
      "trace-waterfall",
      "inline-media",
    ]);

    expect(
      parseOpenBotToolResultCards(JSON.stringify({ kind: "setting-link", settingId: "channels" })),
    ).toEqual([{ kind: "setting-link", settingId: "channels" }]);

    // Unwraps MCP `{ content: [{ type: "text", text }] }` (JSON or fenced) and `{ structuredContent }` envelopes.
    expect(
      parseOpenBotToolResultCards({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              secretRequest: {
                requestId: "sec-mcp-1",
                method: "password",
                origin: "https://mcp.example.com",
              },
            }),
          },
        ],
      }),
    ).toEqual([
      {
        kind: "browser-secret",
        requestId: "sec-mcp-1",
        method: "password",
        origin: "https://mcp.example.com",
      },
    ]);

    expect(
      parseOpenBotToolResultCards({
        structuredContent: {
          kind: "setting-link",
          settingId: "browser",
        },
        content: [
          {
            type: "text",
            text: JSON.stringify({ kind: "setting-link", settingId: "browser" }),
          },
        ],
      }),
    ).toEqual([{ kind: "setting-link", settingId: "browser" }]);
  });

  it("parses near-payment-record, mcp-sign-in, and credits-hold cards", () => {
    const input = [
      "```openbot-card",
      JSON.stringify([
        {
          kind: "near-payment-record",
          state: "paid",
          amount: "2.5",
          symbol: "NEAR",
          domain: "api.example.com",
          reason: "API top-up",
          automatic: true,
          transactionHash: "tx123abc",
        },
        {
          kind: "mcp-sign-in",
          mcpServerId: "srv-linear",
          name: "Linear MCP",
          url: "https://mcp.linear.app/sse",
          signedIn: false,
        },
        {
          kind: "credits-hold",
          reason: "balance",
          cost: 20,
          balance: 5,
          images: 2,
        },
      ]),
      "```",
    ].join("\n");

    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.text).toBe("");
    expect(parsed.cards).toEqual([
      {
        kind: "near-payment-record",
        state: "paid",
        amount: "2.5",
        symbol: "NEAR",
        domain: "api.example.com",
        reason: "API top-up",
        automatic: true,
        transactionHash: "tx123abc",
      },
      {
        kind: "mcp-sign-in",
        mcpServerId: "srv-linear",
        name: "Linear MCP",
        url: "https://mcp.linear.app/sse",
        signedIn: false,
      },
      {
        kind: "credits-hold",
        reason: "balance",
        cost: 20,
        balance: 5,
        images: 2,
      },
    ]);
  });

  it("ignores malformed JSON blocks without stripping them", () => {
    const input = "```openbot-card\n{not-json}\n```";
    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.cards).toEqual([]);
    expect(parsed.text).toBe(input);
  });
});

describe("parseChatVisualBridgeMessage", () => {
  it("parses JSON-RPC 2.0 visual bridge messages and rejects unsafe URLs", () => {
    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        method: CHAT_VISUAL_SIZE_CHANGED,
        params: { height: 420 },
      }),
    ).toEqual({ type: "size", height: 420 });

    expect(parseChatVisualBridgeMessage({ __openbotVisual: "size", height: 310 })).toEqual({
      type: "size",
      height: 310,
    });

    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        id: 1,
        method: CHAT_VISUAL_MESSAGE,
        params: { role: "user", content: [{ type: "text", text: "Filter by Q4" }] },
      }),
    ).toEqual({ type: "message", id: 1, text: "Filter by Q4" });

    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        id: 2,
        method: CHAT_VISUAL_UPDATE_MODEL_CONTEXT,
        params: { content: [{ type: "text", text: "Selected region: EU" }] },
      }),
    ).toEqual({ type: "context", id: 2, text: "Selected region: EU" });

    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        id: 3,
        method: CHAT_VISUAL_OPEN_LINK,
        params: { url: "https://example.com/docs" },
      }),
    ).toEqual({ type: "open-link", id: 3, url: "https://example.com/docs" });

    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        id: 4,
        method: CHAT_VISUAL_OPEN_LINK,
        params: { url: "javascript:alert(1)" },
      }),
    ).toEqual({ type: "refused", id: 4 });

    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        id: 5,
        method: CHAT_VISUAL_REQUEST_DISPLAY_MODE,
        params: { mode: "fullscreen" },
      }),
    ).toEqual({ type: "display-mode", id: 5, mode: "fullscreen" });

    expect(
      parseChatVisualBridgeMessage({
        jsonrpc: "2.0",
        method: CHAT_VISUAL_SELECTION_CHANGED,
        params: { text: "Revenue grew 24%", top: 10, left: 20, bottom: 30, right: 120 },
      }),
    ).toEqual({
      type: "selection",
      text: "Revenue grew 24%",
      rect: { top: 10, left: 20, bottom: 30, right: 120 },
    });
  });
});

describe("OpenBot secondary cards and helpers", () => {
  it("parses comparison-table, routine-run, feedback-sent, and media generation cards", () => {
    expect(
      normalizeOpenBotCardPayload({
        kind: "comparison-table",
        title: "Plan comparison",
        headers: ["Feature", "Free", "Pro"],
        rows: [
          ["Offline", true, true],
          ["Sync", false, "✓"],
        ],
      }),
    ).toEqual({
      kind: "comparison-table",
      title: "Plan comparison",
      headers: ["Feature", "Free", "Pro"],
      rows: [
        ["Offline", "✓", "✓"],
        ["Sync", "—", "✓"],
      ],
    });

    expect(
      isComparisonTable(
        ["Feature", "A", "B"],
        [
          ["Local", "✓", "—"],
          ["Fast", "✓", "✓"],
        ],
      ),
    ).toBe(true);
    expect(isComparisonTable(["Feature", "A"], [["Local", "✓"]])).toBe(false);

    expect(
      normalizeOpenBotCardPayload({
        kind: "routine-run-cards",
        runs: [
          {
            runId: "run-1",
            routineId: "rtn-1",
            routineName: "Morning Digest",
            status: "running",
            timestamp: "2026-01-01T08:00:00.000Z",
            progress: "Reading inbox",
          },
          {
            runId: "run-2",
            routineId: "rtn-2",
            routineName: "Nightly Sync",
            status: "failed",
            startedAt: "2026-01-01T07:00:00.000Z",
            endedAt: "2026-01-01T07:01:00.000Z",
            failure: "Rate limited",
          },
        ],
      }),
    ).toEqual({
      kind: "routine-run",
      runs: [
        {
          runId: "run-1",
          routineId: "rtn-1",
          routineName: "Morning Digest",
          status: "running",
          startedAt: "2026-01-01T08:00:00.000Z",
          progress: "Reading inbox",
        },
        {
          runId: "run-2",
          routineId: "rtn-2",
          routineName: "Nightly Sync",
          status: "failed",
          startedAt: "2026-01-01T07:00:00.000Z",
          endedAt: "2026-01-01T07:01:00.000Z",
          failure: "Rate limited",
        },
      ],
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "feedback-sent",
        title: "Voice notes stutter on Bluetooth",
        number: 412,
        url: "https://github.com/openbot-hub/openbot/issues/412",
        withdrawn: false,
      }),
    ).toEqual({
      kind: "feedback-sent",
      title: "Voice notes stutter on Bluetooth",
      number: 412,
      url: "https://github.com/openbot-hub/openbot/issues/412",
      withdrawn: false,
    });

    expect(
      normalizeOpenBotCardPayload({
        kind: "video-generation",
        status: "generating",
        aspectRatio: "landscape",
        resolution: "1280x720",
        durationSeconds: 8,
        prompt: "Ocean waves at dusk",
        attachment: { id: "att-1", name: "waves.mp4" },
      }),
    ).toEqual({
      kind: "inline-media",
      mediaKind: "video",
      status: "generating",
      aspectRatio: "landscape",
      resolution: "1280x720",
      durationSeconds: 8,
      prompt: "Ocean waves at dusk",
      title: "waves.mp4",
      attachmentId: "att-1",
    });

    expect(mediaRatioValue("portrait", "image")).toBe("4 / 5");
    expect(mediaRatioValue("portrait", "video")).toBe("9 / 16");
    expect(mediaRatioValue("landscape", "video")).toBe("16 / 9");
  });

  it("preserves tabs and leading/repeated spaces in keptSpaces", () => {
    expect(keptSpaces("  hello  world")).toBe("\u00a0\u00a0hello\u00a0 world");
    expect(keptSpaces("\t  hello")).toBe("\u00a0\u00a0\u00a0\u00a0\u00a0 hello");
  });

  it("tracks 30-minute per-device agent requests", () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
      },
    });
    try {
      clearAgentRequests();
      const t0 = 1_000_000;
      noteAgentRequest("srv-1", "bot-a", t0);
      expect(agentAskedHere("srv-1", "bot-a", t0 + 1_000)).toBe(true);
      expect(agentAskedHere("srv-1", "bot-b", t0 + 1_000)).toBe(false);
      expect(agentAskedHere("srv-1", "bot-a", t0 + AGENT_REQUEST_WINDOW_MS + 1)).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
    }
  });

  it("deduplicates answered and in-flight prompts across reconnects", () => {
    useAnsweredPromptsStore.getState().reset();
    const { setSubmitted, setPresented } = useAnsweredPromptsStore.getState();

    const p1 = { agentId: "bot-1", threadId: "th-1", turnId: "t-1", requestId: "req-1" };
    const p2 = { agentId: "bot-1", threadId: "th-1", turnId: "t-2", requestId: "req-2" };

    markPromptSubmitted((update) => setSubmitted("env-1", update), p1);
    const afterSubmit = useAnsweredPromptsStore.getState();
    const markers1 = {
      presentedPromptResolutions: afterSubmit.presentedByServer["env-1"] ?? {},
      submittedPromptRequests: afterSubmit.submittedByServer["env-1"] ?? {},
    };
    expect(isPromptSuppressed(p1, markers1)).toBe(true);
    expect(isPromptSuppressed(p2, markers1)).toBe(false);
    expect(filterDedupedPrompts([p1, p2], markers1)).toEqual([p2]);

    markPromptPresented((update) => setPresented("env-1", update), p2);
    const afterPresent = useAnsweredPromptsStore.getState();
    const markers2 = {
      presentedPromptResolutions: afterPresent.presentedByServer["env-1"] ?? {},
      submittedPromptRequests: afterPresent.submittedByServer["env-1"] ?? {},
    };
    expect(filterDedupedPrompts([p1, p2], markers2)).toEqual([]);
  });

  it("prioritizes sidebar machine vs storage alert cards matching OpenBot", () => {
    const envId = EnvironmentId.make("env-host");
    const snapshot: HostResourcesSnapshot = {
      sampledAt: 1_700_000_000_000,
      cpuUtilization: 0.98,
      cpuCount: 8,
      availableMemoryBytes: 2 * 1024 ** 3,
      totalMemoryBytes: 16 * 1024 ** 3,
      diskFreeBytes: 500 * 1024 ** 2,
      diskTotalBytes: 100 * 1024 ** 3,
    };

    const thresholds = { diskPercent: 85, memoryPercent: 90, cpuPercent: 95 };
    const machine = computeMachineAlert(envId, snapshot, thresholds);
    const storage = computeStorageAlert(envId, snapshot, true);
    expect(machine?.metric).toBe("disk");
    expect(machine?.critical).toBe(true);
    expect(storage?.level).toBe("full");
    // Disk machine alert takes precedence over storage alert.
    expect(selectSidebarAlertCard(machine, storage)?.kind).toBe("machine");

    const cpuOnlyMachine = computeMachineAlert(
      envId,
      {
        ...snapshot,
        diskFreeBytes: 50 * 1024 ** 3,
      },
      thresholds,
    );
    expect(cpuOnlyMachine?.metric).toBe("cpu");
    // Full storage alert takes precedence over non-disk machine alert.
    expect(selectSidebarAlertCard(cpuOnlyMachine, storage)?.kind).toBe("storage");
  });
});
