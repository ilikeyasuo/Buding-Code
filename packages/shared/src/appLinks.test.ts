import { describe, expect, it } from "vite-plus/test";

import { appLinkUrl } from "./appLinks.ts";
import { openBotMarketLink, openBotMarketPath } from "./openbotLinks.ts";

describe("OpenBot inbound links", () => {
  it("normalizes native and web links to a typed preview without accepting action parameters", () => {
    const id = "abcDEF0123456789_-abcd";
    expect(openBotMarketPath("/app?agent=" + id)).toEqual({
      _tag: "template",
      link: "https://openbot.run/agents/" + id,
    });
    expect(openBotMarketLink("openbot://agents/" + id)).toEqual(openBotMarketPath("agents/" + id));
    for (const [kind, query] of [
      ["agent", "marketplaceAgent"],
      ["skill", "marketplaceSkill"],
    ] as const) {
      const path = "marketplace/" + kind + "s/daily-brief";
      const want = { _tag: "listingLink", kind, link: "https://openbot.run/" + path };
      for (const scheme of ["openbot", "t3code", "t3nitro-dev"])
        expect(openBotMarketLink(scheme + "://" + path)).toEqual(want);
      expect(openBotMarketLink(want.link)).toEqual(want);
      expect(openBotMarketPath("/app?" + query + "=daily-brief")).toEqual(want);
    }
    for (const url of [
      "openbot://mcp-auth?code=private",
      "openbot://agents/short",
      "openbot://marketplace/skills/skill?install=1",
      "openbot://marketplace/agents/demo#update",
      "openbot://marketplace/agents/demo/extra",
      "https://other.example/marketplace/agents/demo",
      "https://openbot.run@other.example/agents/" + id,
      "https://openbot.run/marketplace/skills/Bad",
    ])
      expect(openBotMarketLink(url)).toBeNull();
    expect(openBotMarketLink("openbot://marketplace/agents/../skills/demo")).toEqual(
      openBotMarketLink("https://openbot.run/marketplace/skills/demo"),
    );
    expect(openBotMarketPath("/threads/env/thread?agent=" + id)).toBeNull();
  });
});

describe("appLinkUrl", () => {
  it("accepts schemes another app opens", () => {
    expect(appLinkUrl("obsidian://open?vault=vault&file=Note")).toBe(
      "obsidian://open?vault=vault&file=Note",
    );
    expect(appLinkUrl("t3-thread://v2/env/thread")).toBe("t3-thread://v2/env/thread");
    expect(appLinkUrl("mailto:a@example.com")).toBe("mailto:a@example.com");
  });

  it("rejects schemes the browser loads itself, and non-URLs", () => {
    for (const url of [
      "https://example.com",
      "http://example.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "blob:https://example.com/id",
      "about:blank",
      "view-source:https://example.com",
      "chrome://settings",
      "filesystem:https://example.com/temporary/a",
      "not a url",
    ]) {
      expect(appLinkUrl(url), url).toBeNull();
    }
  });
});
