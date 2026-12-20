import type { InboundFile } from "./messaging-types";

export type MessagingPostFailure = "gone" | "not-running" | "refused" | "unknown";

export type MessagingTelegramSend =
  | { action: "reply"; chatId?: string; threadKey: string; messageId: string; text: string }
  | { action: "post"; chatId?: string; threadKey?: string; text: string }
  | { action: "react"; chatId?: string; messageId: string; emoji: string };

export interface MessagingTelegramMention {
  connectionId: string;
  chatName: string;
  chatId: string;
  threadKey: string;
  messageId: string;
  authorId: string;
  authorName: string;
  text: string;
  receivedAt: string;
}

export type MessagingSlackSend =
  | { action: "reply"; channelId: string; threadId: string; text: string }
  | { action: "post"; channelId: string; text: string }
  | { action: "react"; channelId: string; messageId: string; emoji: string };

export interface MessagingSlackMention {
  connectionId: string;
  workspaceName: string;
  channelId: string;
  channelName: string;
  messageId: string;
  threadId: string;
  authorId: string;
  authorName: string;
  text: string;
  files: readonly InboundFile[];
  receivedAt: string;
}

export type MessagingDiscordSend =
  | { action: "reply"; channelId: string; messageId: string; text: string }
  | { action: "post"; channelId: string; text: string }
  | { action: "react"; channelId: string; messageId: string; emoji: string };

export interface MessagingDiscordMention {
  connectionId: string;
  serverName: string;
  channelId: string;
  channelName: string;
  messageId: string;
  authorId: string;
  authorName: string;
  authorRoleIds: readonly string[];
  text: string;
  files: readonly InboundFile[];
  receivedAt: string;
}

export type MessagingMentionResult = "none" | "started" | "skipped";

export interface MessagingAnswerFile {
  name: string;
  path: string;
  mimeType: string;
}
