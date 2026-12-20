import { describe, expect, it } from "vite-plus/test";

import { normalizeOpenBotCardPayload, parseOpenBotMessageCards } from "./parseOpenBotChatCards";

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

  it("normalizes every supported card kind", () => {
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
  });

  it("ignores malformed JSON blocks without stripping them", () => {
    const input = "```openbot-card\n{not-json}\n```";
    const parsed = parseOpenBotMessageCards(input);
    expect(parsed.cards).toEqual([]);
    expect(parsed.text).toBe(input);
  });
});
