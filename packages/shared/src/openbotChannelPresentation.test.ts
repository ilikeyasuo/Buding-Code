import type { OpenBotChannelMessage, OpenBotChannelTask } from "@t3tools/contracts/openbotChannels";
import { describe, expect, it } from "vite-plus/test";

import {
  channelRows,
  channelTaskInlineInstruction,
  channelTaskInstructionPreview,
  isLongChannelMessage,
} from "./openbotChannelPresentation.ts";

let seq = 0;

function makeMessage(
  id: string,
  author: OpenBotChannelMessage["author"],
  message: Partial<OpenBotChannelMessage["message"]>,
  taskId: string | null = null,
): OpenBotChannelMessage {
  return {
    id,
    channelId: "ch-1",
    sequence: ++seq,
    author,
    taskId,
    superseded: false,
    message: {
      id,
      author: author.kind === "member" ? "user" : "assistant",
      text: "",
      createdAt: "2026-12-18T10:00:00.000Z",
      status: "completed",
      ...message,
    },
  };
}

describe("channelRows", () => {
  it("classifies agent system handoff messages separately from coordinator notices", () => {
    const lead = { kind: "agent" as const, id: "bot-lead", name: "Lead" };
    const dev = { kind: "agent" as const, id: "bot-dev", name: "Dev" };
    const coordinator = { kind: "coordinator" as const, id: "coordinator", name: "OpenBot" };
    const member = { kind: "member" as const, id: "local", name: "You" };

    const messages: OpenBotChannelMessage[] = [
      makeMessage("m-user", member, { text: "Fix the bug" }),
      makeMessage("m-route", coordinator, {
        author: "system",
        itemType: "channel-routing-event:assigned:bot-lead",
      }),
      makeMessage("m-lead-1", lead, { text: "Dispatching now." }, "task-1"),
      makeMessage(
        "m-handoff",
        lead,
        {
          author: "system",
          text: "Dev: ### Fix the bug\nCheck `ChannelTimeline.tsx`.",
        },
        "task-1",
      ),
      makeMessage("m-lead-2", lead, { text: "Queued for Dev." }, "task-1"),
      makeMessage("m-notice", coordinator, {
        author: "system",
        text: "Channel instructions updated.",
      }),
      makeMessage("m-dev-reply", dev, { text: "Done." }, "task-2"),
      makeMessage(
        "m-lead-commentary",
        lead,
        { author: "assistant", itemType: "commentary", text: "Waiting on Dev." },
        "task-1",
      ),
      makeMessage("m-reset", coordinator, {
        author: "system",
        itemType: "context-reset",
        text: "New conversation",
      }),
    ];

    const tasks: OpenBotChannelTask[] = [];
    const rows = channelRows(messages, tasks);

    expect(
      rows.map((row) =>
        row.kind === "message"
          ? { kind: row.kind, key: row.key, continued: row.continued }
          : { kind: row.kind, key: row.key },
      ),
    ).toEqual([
      { kind: "day", key: "day:m-user" },
      { kind: "message", key: "m-user", continued: false },
      { kind: "routing", key: "m-route" },
      { kind: "message", key: "m-lead-1", continued: false },
      { kind: "handoff", key: "m-handoff" },
      // Handoff resets author grouping so Lead's next message shows its header again.
      { kind: "message", key: "m-lead-2", continued: false },
      { kind: "notice", key: "m-notice" },
      { kind: "message", key: "m-dev-reply", continued: false },
      { kind: "commentary", key: "m-lead-commentary" },
      { kind: "reset", key: "m-reset" },
    ]);
  });

  it("keeps commentary grouped under its own bot reply across a handoff row", () => {
    const lead = { kind: "agent" as const, id: "bot-lead", name: "Lead" };
    const dev = { kind: "agent" as const, id: "bot-dev", name: "Dev" };

    const rows = channelRows(
      [
        makeMessage("m-lead-reply", lead, { text: "Starting task." }, "task-1"),
        makeMessage("m-handoff", lead, { author: "system", text: "Dev: Run checks" }, "task-1"),
        makeMessage("m-dev-reply", dev, { text: "Checks passed." }, "task-2"),
        makeMessage(
          "m-lead-note",
          lead,
          { author: "assistant", itemType: "commentary", text: "Wrapping up." },
          "task-1",
        ),
      ],
      [],
    );

    expect(rows.map((row) => `${row.kind}:${row.key}`)).toEqual([
      "day:day:m-lead-reply",
      "message:m-lead-reply",
      "commentary:m-lead-note",
      "handoff:m-handoff",
      "message:m-dev-reply",
    ]);
  });
});

describe("channelTaskInstructionPreview", () => {
  it("strips a redundant leading structured or plain mention of the task owner", () => {
    expect(
      channelTaskInstructionPreview("@[老A](agent:bot-老a) 检查一下前端", "bot-老a", "老A"),
    ).toBe("检查一下前端");
    expect(channelTaskInstructionPreview("@老A：看看这个", "bot-老a", "老A")).toBe("看看这个");
    expect(channelTaskInstructionPreview("@老A, check the logs", "bot-老a", "老A")).toBe(
      "check the logs",
    );
    expect(
      channelTaskInstructionPreview(
        "  @[老A](agent:bot-老a) @[老B](agent:bot-老b) 一起排查",
        "bot-老a",
        "老A",
      ),
    ).toBe("@老B 一起排查");
    expect(channelTaskInstructionPreview("老A: 检查一下前端", "bot-老a", "老A")).toBe(
      "检查一下前端",
    );
    expect(channelTaskInstructionPreview("老A：排查这个问题", "bot-老a", "老A")).toBe(
      "排查这个问题",
    );
  });

  it("keeps the expanded mention when nothing follows and keeps mentions of other bots", () => {
    expect(channelTaskInstructionPreview("@[老A](agent:bot-老a)", "bot-老a", "老A")).toBe("@老A");
    expect(channelTaskInstructionPreview("@老A   ", "bot-老a", "老A")).toBe("@老A");
    expect(channelTaskInstructionPreview("@老A2 看看这个", "bot-老a", "老A")).toBe(
      "@老A2 看看这个",
    );
    expect(
      channelTaskInstructionPreview("@[老A](agent:bot-other) 看看这个", "bot-老a", "老A"),
    ).toBe("@老A 看看这个");
    expect(channelTaskInstructionPreview("@[老A](agent:bot-老a) 看看这个", null, "A member")).toBe(
      "@老A 看看这个",
    );
  });
});

describe("channelTaskInlineInstruction", () => {
  it("drops a bare owner mention so cards that already print the owner name do not duplicate it", () => {
    expect(channelTaskInlineInstruction("@[老A](agent:bot-老a)", "bot-老a", "老A")).toBe("");
    expect(channelTaskInlineInstruction("@老A   ", "bot-老a", "老A")).toBe("");
    expect(
      channelTaskInlineInstruction("@[老A](agent:bot-老a) 检查一下前端", "bot-老a", "老A"),
    ).toBe("检查一下前端");
    expect(channelTaskInlineInstruction("@[老B](agent:bot-老b)", "bot-老a", "老A")).toBe("@老B");
  });
});

describe("isLongChannelMessage", () => {
  it("stays false at or below the character and line thresholds", () => {
    expect(isLongChannelMessage("")).toBe(false);
    expect(isLongChannelMessage("a".repeat(1200))).toBe(false);
    expect(
      isLongChannelMessage(Array.from({ length: 18 }, (_, i) => `line ${i + 1}`).join("\n")),
    ).toBe(false);
    expect(isLongChannelMessage(`\n\n${"a".repeat(1200)}\n\n`)).toBe(false);
  });

  it("returns true when trimmed text exceeds the character or line threshold", () => {
    expect(isLongChannelMessage("a".repeat(1201))).toBe(true);
    expect(
      isLongChannelMessage(Array.from({ length: 19 }, (_, i) => `line ${i + 1}`).join("\n")),
    ).toBe(true);
    expect(
      isLongChannelMessage(Array.from({ length: 19 }, (_, i) => `line ${i + 1}`).join("\r\n")),
    ).toBe(true);
  });
});
