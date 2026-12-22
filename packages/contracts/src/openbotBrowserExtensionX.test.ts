import { describe, expect, it } from "vite-plus/test";

import {
  OPENBOT_BROWSER_EXTENSION_X_RULES_PATH,
  X_AGENT_LISTING_ID,
  X_PAGE_PARTS,
  X_PAGE_RULES_DEFAULT,
  X_PAGE_RULES_ROUTE,
  X_PAYLOAD_LIMITS,
  decodeXPageRules,
  decodeXReplyPayload,
  xPageRulesHash,
} from "./openbotBrowserExtensionX.ts";

describe("openbotBrowserExtensionX", () => {
  it("exports canonical route and listing identifiers", () => {
    expect(X_AGENT_LISTING_ID).toBe("openbot-curated-agent-x-desk");
    expect(X_PAGE_RULES_ROUTE).toBe("/api/openbot/browser-extension/x-rules");
    expect(OPENBOT_BROWSER_EXTENSION_X_RULES_PATH).toBe(X_PAGE_RULES_ROUTE);
    expect(X_PAGE_PARTS).toHaveLength(11);
  });

  it("decodes valid X page rules and rejects malformed rules", () => {
    expect(decodeXPageRules(X_PAGE_RULES_DEFAULT)).toEqual(X_PAGE_RULES_DEFAULT);

    expect(
      decodeXPageRules({
        ...X_PAGE_RULES_DEFAULT,
        mention: "Bad-Handle!",
      }),
    ).toBeNull();

    expect(
      decodeXPageRules({
        ...X_PAGE_RULES_DEFAULT,
        selectors: {
          ...X_PAGE_RULES_DEFAULT.selectors,
          composer: [],
        },
      }),
    ).toBeNull();

    expect(
      decodeXPageRules({
        ...X_PAGE_RULES_DEFAULT,
        selectors: {
          ...X_PAGE_RULES_DEFAULT.selectors,
          dialog: ["a".repeat(301)],
        },
      }),
    ).toBeNull();
  });

  it("produces deterministic SHA-256 hashes independent of selector key order", async () => {
    const reversedSelectors = Object.fromEntries(
      [...X_PAGE_PARTS].reverse().map((part) => [part, X_PAGE_RULES_DEFAULT.selectors[part]]),
    ) as typeof X_PAGE_RULES_DEFAULT.selectors;

    const hashA = await xPageRulesHash(X_PAGE_RULES_DEFAULT);
    const hashB = await xPageRulesHash({
      mention: X_PAGE_RULES_DEFAULT.mention,
      selectors: reversedSelectors,
    });
    const hashDifferent = await xPageRulesHash({
      ...X_PAGE_RULES_DEFAULT,
      mention: "custom_bot",
    });

    expect(hashA).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashDifferent);
  });

  it("decodes valid X reply payloads and rejects unsafe URLs or out-of-range indices", () => {
    const valid = {
      message: "Summarize this thread",
      pageUrl: "https://x.com/alice/status/1234567890123456789",
      replyTo: 0,
      posts: [
        {
          authorName: "Alice",
          handle: "@alice",
          time: "2026-01-01T00:00:00.000Z",
          url: "https://x.com/alice/status/1234567890123456789",
          text: "Hello world",
          article: "",
          media: ["https://pbs.twimg.com/media/sample.jpg"],
        },
      ],
    };

    expect(decodeXReplyPayload(valid)).toEqual(valid);

    expect(
      decodeXReplyPayload({
        ...valid,
        pageUrl: "javascript:alert(1)",
      }),
    ).toBeNull();

    expect(
      decodeXReplyPayload({
        ...valid,
        replyTo: 1,
      }),
    ).toBeNull();

    expect(
      decodeXReplyPayload({
        ...valid,
        posts: [],
      }),
    ).toBeNull();

    expect(
      decodeXReplyPayload({
        ...valid,
        posts: [
          {
            ...valid.posts[0]!,
            media: Array.from(
              { length: X_PAYLOAD_LIMITS.media + 1 },
              (_, i) => `https://pbs.twimg.com/media/${i}.jpg`,
            ),
          },
        ],
      }),
    ).toBeNull();
  });
});
