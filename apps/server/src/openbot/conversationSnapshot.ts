import type { ConversationSnapshot } from "@t3tools/openbot-vendor";

import type { TurnMessage } from "./ChannelThreads.ts";

/** A bot thread's replies as the OpenBot channel layer reads a conversation. */
export const toConversationSnapshot = (
  agentId: string,
  openbotThreadId: string,
  messages: ReadonlyArray<TurnMessage>,
  activeTurnId: string | null = null,
): ConversationSnapshot => ({
  agentId,
  threadId: openbotThreadId,
  activeTurnId,
  revision: messages.length,
  messages: messages.map((message) => ({
    id: message.id,
    turnId: message.turnId,
    author: "assistant",
    source: "assistant",
    text: message.text,
    createdAt: message.createdAt,
    status: message.streaming ? "streaming" : "completed",
  })),
});
