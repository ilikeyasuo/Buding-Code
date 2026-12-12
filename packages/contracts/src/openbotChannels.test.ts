import { assert, it } from "@effect/vitest";

import {
  type OpenBotChannelMessage,
  type OpenBotChannelTask,
  openBotDictatedReply,
} from "./openbotChannels.ts";

const message = (
  id: string,
  sequence: number,
  author: OpenBotChannelMessage["author"],
  fields: Partial<OpenBotChannelMessage["message"]> & { readonly superseded?: boolean } = {},
): OpenBotChannelMessage => ({
  id,
  channelId: "channel",
  sequence,
  author,
  taskId: "task",
  superseded: fields.superseded ?? false,
  message: {
    id,
    author: author.kind == "agent" ? "assistant" : "user",
    text: `${id} text`,
    createdAt: "2026-12-13T00:00:00.000Z",
    status: "completed",
    ...fields,
  },
});

const task = (state: OpenBotChannelTask["state"]) =>
  ({ id: "task", requestMessageId: "sent", state }) as OpenBotChannelTask;

const person = { kind: "member" as const, id: "local", name: "You" };
const dana = { kind: "agent" as const, id: "dana", name: "Dana" };

it("waits for the dictated message's task, then reads its last answer", () => {
  const messages = [
    message("sent", 1, person),
    message("answer", 2, dana),
    message("retracted", 3, dana, { superseded: true }),
    message("note", 4, dana, { itemType: "commentary" }),
  ];
  assert.isNull(openBotDictatedReply({ messages, tasks: [task("running")] }, "sent"));
  assert.strictEqual(
    openBotDictatedReply({ messages, tasks: [task("completed")] }, "sent")?.answer?.id,
    "answer",
  );
});

it("reads nothing when the task ended without a finished answer", () => {
  const messages = [message("sent", 1, person), message("cut", 2, dana, { status: "interrupted" })];
  assert.deepStrictEqual(openBotDictatedReply({ messages, tasks: [task("failed")] }, "sent"), {
    answer: null,
  });
});
