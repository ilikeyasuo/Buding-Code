import { describe, expect, it } from "vite-plus/test";

import {
  normalizeOpenBotCardPayload,
  parseOpenBotMessageCards,
  parseOpenBotToolResultCards,
} from "./openbotChatCards.ts";

describe("openbotChatCards", () => {
  it("parses openbot-card fenced blocks and strips them from prose", () => {
    const input = [
      "Here is your link:",
      "```openbot-card",
      JSON.stringify({
        kind: "setting-link",
        settingId: "vault",
        title: "Open Vault",
        path: ["OpenBot", "Vault"],
        note: "Manage saved logins",
      }),
      "```",
      "Done.",
    ].join("\n");

    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.text).toBe("Here is your link:\n\nDone.");
    expect(parsed.cards).toEqual([
      {
        kind: "setting-link",
        settingId: "vault",
        title: "Open Vault",
        path: ["OpenBot", "Vault"],
        note: "Manage saved logins",
      },
    ]);
  });

  it("parses openbot-chart DSL, openbot-visual HTML, and HTML comment cards", () => {
    const input = [
      "```openbot-chart",
      "type: bar",
      "title: Weekly Tasks",
      "Day,Completed",
      "Mon,4",
      "Tue,7",
      "```",
      "```openbot-visual",
      "<title>Summary</title><div>Hello</div>",
      "```",
      '<!-- openbot-card: {"kind":"google-apps-stop","stop":"limit","app":"gmail","callsUsed":10,"allowance":10} -->',
    ].join("\n");

    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.text).toBe("");
    expect(parsed.cards).toHaveLength(3);
    expect(parsed.cards[0]).toMatchObject({
      kind: "chart",
      chartType: "bar",
      title: "Weekly Tasks",
    });
    expect(parsed.cards[1]).toMatchObject({ kind: "chat-visual", title: "Summary" });
    expect(parsed.cards[2]).toMatchObject({
      kind: "google-apps-stop",
      stop: "limit",
      app: "gmail",
      callsUsed: 10,
      allowance: 10,
    });
  });

  it("normalizes all major card kinds and tool results", () => {
    const kinds = [
      { kind: "skill-suggestion", skillName: "Daily Digest", question: "Install?" },
      {
        kind: "browser-secret",
        requestId: "req-1",
        method: "password",
        origin: "https://example.com",
      },
      { kind: "dashboard-page", pageId: "pg-1", title: "KPIs", publicUrl: "https://dash.example" },
      { kind: "marketplace-suggestion", appId: "app-1", name: "Planner", description: "Plan day" },
      { kind: "routine", routineId: "rt-1", routineName: "Morning brief", cron: "0 9 * * *" },
      { kind: "routine-webhook", routineId: "rt-2", routineName: "Hook", url: "https://hook.test" },
      { kind: "media-approval", mediaKind: "image", prompt: "Sunset", costCredits: 2 },
      {
        kind: "meet-transcript",
        phase: "live",
        title: "Standup",
        lines: [{ speaker: "Ada", text: "Hi" }],
      },
      { kind: "instructions-change", before: "old", after: "new", filePath: "SOUL.md" },
      {
        kind: "server-install",
        name: "mac-mini",
        command: "curl -fsSL https://example/install | sh",
      },
      {
        kind: "trace-waterfall",
        title: "Run",
        spans: [{ id: "s1", parentId: null, name: "Plan", kind: "model", start: 0, end: 120 }],
      },
      { kind: "health-request", action: "read", types: ["steps"], status: "pending" },
      {
        kind: "inline-media",
        mediaKind: "image",
        src: "https://example.com/a.png",
        status: "completed",
      },
    ];

    for (const raw of kinds) {
      const normalized = normalizeOpenBotCardPayload(raw);
      expect(normalized?.kind).toBe(raw.kind);
    }

    const fromTool = parseOpenBotToolResultCards({
      structuredContent: {
        card: { kind: "routine", routineId: "r-9", routineName: "Nightly", active: true },
      },
    });
    expect(fromTool).toHaveLength(1);
    expect(fromTool[0]?.kind).toBe("routine");
  });

  it("preserves standard fenced code blocks and malformed openbot-card fences untouched", () => {
    const input = [
      "Standard snippets:",
      "```ts",
      "const x: number = 42;",
      "```",
      "```json",
      '{"hello": "world"}',
      "```",
      "```html",
      "<div>plain html block</div>",
      "```",
      "```openbot-card",
      "{not valid json",
      "```",
    ].join("\n");

    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.cards).toEqual([]);
    expect(parsed.text).toBe(input);
  });
});
