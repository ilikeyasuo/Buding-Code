// oxlint-disable-next-line effecttsgo/node-builtin-import -- Deterministic sha256 normalization keeps long ACP message ids within OpenBot's 128-char identifier cap.
import * as NodeCrypto from "node:crypto";

import type { ConversationSnapshot } from "@t3tools/openbot-vendor";

import type { TurnMessage } from "./ChannelThreads.ts";

const MAX_BASE_MESSAGE_ID_LENGTH = 110;

// OpenBot's channel store rejects stored message ids over 128 chars (including `:narration:0`).
export const normalizeChannelMessageId = (id: string): string =>
  id.length <= MAX_BASE_MESSAGE_ID_LENGTH
    ? id
    : `msg-${NodeCrypto.createHash("sha256").update(id).digest("hex").slice(0, 48)}`;

// OpenBot identifies narration by the provider item id. T3 message ids are opaque.
export const narrationId = (id: string) => `${normalizeChannelMessageId(id)}:narration:0`;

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
    id:
      message.phase == "commentary"
        ? narrationId(message.id)
        : normalizeChannelMessageId(message.id),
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
