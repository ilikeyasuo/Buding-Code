import { describe, expect, it } from "vite-plus/test";

import {
  resolveChannelPinnedIdSet,
  resolveChannelPinnedMessages,
  resolveMessageReactionChips,
  resolveViewerReactions,
} from "./openbotChannelMarks.ts";

describe("openbotChannelMarks (mobile-nitro)", () => {
  it("merges server-supplied pins with optimistic overrides and synthesizes off-page pins", () => {
    const serverPins = [
      {
        messageId: "m-old",
        authorName: "Ada",
        text: "Earlier decision",
        pinnedAt: "2026-12-20T00:00:00.000Z",
        pinnedBy: "local",
      },
    ];
    const pinnedIds = resolveChannelPinnedIdSet({
      serverPins,
      localPinIds: ["m-local-ignored"],
      pinOverrides: { "m-new": true },
    });
    expect([...pinnedIds]).toEqual(["m-old", "m-new"]);

    const list = resolveChannelPinnedMessages({
      channelId: "ch-1",
      serverPins,
      messages: [
        {
          id: "m-new",
          channelId: "ch-1",
          sequence: 5,
          author: { kind: "agent", id: "bot-1", name: "Ada" },
          taskId: null,
          superseded: false,
          message: {
            id: "m-new",
            author: "assistant",
            text: "Fresh summary",
            createdAt: "2026-12-23T00:00:00.000Z",
            status: "completed",
          },
        },
      ],
      pinnedIds,
    });
    expect(list.map((entry) => entry.id)).toEqual(["m-old", "m-new"]);
    expect(list[0]?.message.text).toBe("Earlier decision");
  });

  it("computes aggregated reaction chips with optimistic viewer toggles", () => {
    const serverReactionsByMessage = {
      "m-1": { "👍": ["local", "u2"], "🎉": ["u3"] },
    };
    const serverViewerReactions = { "m-1": "👍" };
    const viewerReactions = resolveViewerReactions({
      serverReactions: serverViewerReactions,
      reactionOverrides: { "m-1": "🔥" },
    });

    const chips = resolveMessageReactionChips({
      messageId: "m-1",
      serverReactionsByMessage,
      serverViewerReactions,
      viewerReactions,
    });
    expect(chips).toEqual([
      { emoji: "👍", count: 1, reactedByViewer: false },
      { emoji: "🎉", count: 1, reactedByViewer: false },
      { emoji: "🔥", count: 1, reactedByViewer: true },
    ]);
  });
});
