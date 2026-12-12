import type { ConversationSnapshot } from "@t3tools/openbot-vendor";

import type { TurnMessage } from "./ChannelThreads.ts";

// OpenBot identifies narration by the provider item id. T3 message ids are opaque.
export const narrationId = (id: string) => `${id}:narration:0`;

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
    id: message.phase == "commentary" ? narrationId(message.id) : message.id,
    itemType:
      message.phase == "commentary" || message.phase == "final_answer"
        ? message.phase
        : "agentMessage",
    turnId: message.turnId,
    author: "assistant",
    source: "assistant",
    text: message.text,
    createdAt: message.createdAt,
    status: message.streaming ? "streaming" : "completed",
  })),
});
