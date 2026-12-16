// @effect-diagnostics nodeBuiltinImport:off -- Slack/WhatsApp webhook HMAC verification requires node:crypto.
import * as NodeCrypto from "node:crypto";
import {
  OpenBotChannelError,
  type OpenBotMessagingAction,
  type OpenBotMessagingConnection,
  type OpenBotMessagingPlatform,
  type OpenBotMessagingResult,
  type OpenBotMessagingSnapshot,
} from "@t3tools/contracts";
import type {
  MessagingDiscordSend,
  MessagingPostFailure,
  MessagingSlackMention,
  MessagingSlackSend,
  MessagingTelegramMention,
  MessagingTelegramSend,
} from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

interface StoredConnection {
  readonly id: string;
  readonly platform: OpenBotMessagingPlatform;
  readonly name: string;
  readonly token: string;
  readonly signingSecret: string | null;
  readonly phoneNumberId: string | null;
  readonly verifyToken: string | null;
  readonly enabled: boolean;
  readonly accountLabel: string | null;
  readonly botId: string | null;
  readonly channelId: string | null;
  readonly defaultChatId: string | null;
  readonly error: string | null;
  readonly updatedAt: string;
}

export interface InboundExternalMessage {
  readonly connectionId: string;
  readonly platform: OpenBotMessagingPlatform;
  readonly chatId: string;
  readonly senderName: string;
  readonly text: string;
  readonly botId: string | null;
  readonly channelId: string | null;
}

export interface BotMessagingHooks {
  readonly changed: () => void;
  readonly onSlackMention?: (mention: MessagingSlackMention) => Effect.Effect<void>;
  readonly onTelegramMention?: (mention: MessagingTelegramMention) => Effect.Effect<void>;
  readonly onInboundMessage?: (message: InboundExternalMessage) => Effect.Effect<void>;
  readonly httpFetch?: typeof fetch;
}

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const webhookPathFor = (platform: OpenBotMessagingPlatform, id: string): string | null => {
  switch (platform) {
    case "slack":
      return `/api/openbot/messaging/slack/${id}`;
    case "telegram":
      return `/api/openbot/messaging/telegram/${id}`;
    case "whatsapp":
      return `/api/openbot/messaging/whatsapp/${id}`;
    case "discord":
      return null;
  }
};

const toPublic = (connection: StoredConnection): OpenBotMessagingConnection => ({
  id: connection.id,
  platform: connection.platform,
  name: connection.name,
  state: connection.error ? "error" : connection.enabled ? "connected" : "disconnected",
  enabled: connection.enabled,
  accountLabel: connection.accountLabel,
  botId: connection.botId,
  channelId: connection.channelId,
  defaultChatId: connection.defaultChatId,
  webhookPath: webhookPathFor(connection.platform, connection.id),
  error: connection.error,
  updatedAt: connection.updatedAt,
});

export const verifySlackSignature = (
  signingSecret: string,
  timestamp: string | undefined,
  rawBody: Uint8Array,
  signature: string | undefined,
  nowMs: number,
): boolean => {
  if (!signingSecret || !timestamp || !signature || !signature.startsWith("v0=")) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > 300) return false;
  const base = `v0:${timestamp}:${Buffer.from(rawBody).toString("utf8")}`;
  const expected = `v0=${NodeCrypto.createHmac("sha256", signingSecret).update(base).digest("hex")}`;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

export const makeBotMessaging = Effect.fn("OpenBot.messaging")(function* (
  stateDir: string,
  hooks: BotMessagingHooks,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-messaging-key", 32);
  const cipher = routineCipher(key);
  const filePath = path.join(stateDir, "openbot-messaging.json");
  const httpFetch = hooks.httpFetch ?? fetch;
  const lock = Semaphore.makeUnsafe(1);

  let connections: StoredConnection[] = [];

  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      connections = yield* Effect.try({
        try: () => {
          const envelope = parseJsonUnknown(raw) as { version?: number; record?: string };
          if (envelope.version !== 1 || typeof envelope.record !== "string") return [];
          const plain = cipher.decrypt(Buffer.from(envelope.record, "base64"));
          const parsed = parseJsonUnknown(plain) as unknown;
          return Array.isArray(parsed) ? (parsed as StoredConnection[]) : [];
        },
        catch: () => [],
      }).pipe(Effect.orElseSucceed(() => []));
    }
  }

  const persist = Effect.fn("OpenBot.messagingPersist")(function* (next: StoredConnection[]) {
    const encrypted = cipher.encrypt(encodeJsonUnknown(next)).toString("base64");
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown({ version: 1, record: encrypted }));
    connections = next;
  });

  const snapshot = (): OpenBotMessagingSnapshot => ({
    connections: connections.map(toPublic),
  });

  const verifyCredentials = Effect.fn("OpenBot.messagingVerify")(function* (input: {
    platform: OpenBotMessagingPlatform;
    token: string;
    phoneNumberId: string | null;
  }) {
    if (input.platform === "telegram") {
      const response = yield* Effect.tryPromise({
        try: () => httpFetch(`https://api.telegram.org/bot${input.token}/getMe`),
        catch: () => refused("Could not reach Telegram Bot API."),
      });
      if (!response.ok)
        return yield* refused(`Telegram rejected the bot token (HTTP ${response.status}).`);
      const body = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => refused("Invalid response from Telegram."),
      })) as { ok?: boolean; result?: { username?: string; first_name?: string } };
      if (!body.ok) return yield* refused("Telegram rejected the bot token.");
      return body.result?.username
        ? `@${body.result.username}`
        : (body.result?.first_name ?? "Telegram Bot");
    }
    if (input.platform === "discord") {
      const response = yield* Effect.tryPromise({
        try: () =>
          httpFetch("https://discord.com/api/v10/users/@me", {
            headers: { Authorization: `Bot ${input.token}` },
          }),
        catch: () => refused("Could not reach Discord API."),
      });
      if (!response.ok)
        return yield* refused(`Discord rejected the bot token (HTTP ${response.status}).`);
      const body = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => refused("Invalid response from Discord."),
      })) as { username?: string };
      return body.username ? `@${body.username}` : "Discord Bot";
    }
    if (input.platform === "slack") {
      const response = yield* Effect.tryPromise({
        try: () =>
          httpFetch("https://slack.com/api/auth.test", {
            method: "POST",
            headers: { Authorization: `Bearer ${input.token}` },
          }),
        catch: () => refused("Could not reach Slack API."),
      });
      if (!response.ok)
        return yield* refused(`Slack rejected the bot token (HTTP ${response.status}).`);
      const body = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => refused("Invalid response from Slack."),
      })) as { ok?: boolean; team?: string; user?: string; error?: string };
      if (!body.ok) return yield* refused(`Slack auth failed: ${body.error ?? "unknown error"}`);
      return [body.team, body.user].filter(Boolean).join(" · ") || "Slack Bot";
    }
    if (!input.phoneNumberId) {
      return yield* refused("WhatsApp requires a Phone Number ID.");
    }
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(input.phoneNumberId!)}`, {
          headers: { Authorization: `Bearer ${input.token}` },
        }),
      catch: () => refused("Could not reach WhatsApp Cloud API."),
    });
    if (!response.ok)
      return yield* refused(`WhatsApp rejected the access token (HTTP ${response.status}).`);
    const body = (yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => ({}),
    }).pipe(Effect.orElseSucceed(() => ({})))) as { display_phone_number?: string };
    return body.display_phone_number ?? input.phoneNumberId;
  });

  const postResult = (
    ok: boolean,
    status?: number,
  ): { posted: true } | { failure: MessagingPostFailure } =>
    ok ? { posted: true } : { failure: status === 401 || status === 403 ? "refused" : "unknown" };

  const sendTelegram = Effect.fn("OpenBot.messagingTelegramSend")(function* (
    connectionId: string,
    send: MessagingTelegramSend,
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "telegram");
    if (!conn) return { failure: "gone" };
    if (!conn.enabled) return { failure: "not-running" };
    const chatId = conn.defaultChatId;
    if (!chatId) return { failure: "refused" };
    const endpoint = send.action === "react" ? "setMessageReaction" : "sendMessage";
    const payload =
      send.action === "react"
        ? {
            chat_id: chatId,
            message_id: Number(send.messageId),
            reaction: [{ type: "emoji", emoji: send.emoji }],
          }
        : {
            chat_id: chatId,
            text: send.text,
            ...(send.action === "reply" ? { reply_to_message_id: Number(send.messageId) } : {}),
          };
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(`https://api.telegram.org/bot${conn.token}/${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: encodeJsonUnknown(payload),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    return postResult(Boolean(response?.ok), response?.status);
  });

  const sendDiscord = Effect.fn("OpenBot.messagingDiscordSend")(function* (
    connectionId: string,
    send: MessagingDiscordSend,
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "discord");
    if (!conn) return { failure: "gone" };
    if (!conn.enabled) return { failure: "not-running" };
    if (send.action === "react") {
      const response = yield* Effect.tryPromise({
        try: () =>
          httpFetch(
            `https://discord.com/api/v10/channels/${encodeURIComponent(send.channelId)}/messages/${encodeURIComponent(send.messageId)}/reactions/${encodeURIComponent(send.emoji)}/@me`,
            {
              method: "PUT",
              headers: { Authorization: `Bot ${conn.token}` },
            },
          ),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      return postResult(Boolean(response?.ok), response?.status);
    }
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(
          `https://discord.com/api/v10/channels/${encodeURIComponent(send.channelId)}/messages`,
          {
            method: "POST",
            headers: {
              Authorization: `Bot ${conn.token}`,
              "Content-Type": "application/json",
            },
            body: encodeJsonUnknown({
              content: send.text.slice(0, 2000),
              ...(send.action === "reply"
                ? { message_reference: { message_id: send.messageId } }
                : {}),
            }),
          },
        ),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    return postResult(Boolean(response?.ok), response?.status);
  });

  const sendSlack = Effect.fn("OpenBot.messagingSlackSend")(function* (
    connectionId: string,
    send: MessagingSlackSend,
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "slack");
    if (!conn) return { failure: "gone" };
    if (!conn.enabled) return { failure: "not-running" };
    const url =
      send.action === "react"
        ? "https://slack.com/api/reactions.add"
        : "https://slack.com/api/chat.postMessage";
    const payload =
      send.action === "react"
        ? {
            channel: send.channelId,
            timestamp: send.messageId,
            name: send.emoji.replace(/:/gu, ""),
          }
        : {
            channel: send.channelId,
            text: send.text,
            ...(send.action === "reply" ? { thread_ts: send.threadId } : {}),
          };
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${conn.token}`,
            "Content-Type": "application/json",
          },
          body: encodeJsonUnknown(payload),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!response?.ok) return postResult(false, response?.status);
    const json = (yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => ({ ok: false }),
    }).pipe(Effect.orElseSucceed(() => ({ ok: false })))) as { ok?: boolean };
    return postResult(json.ok === true, response.status);
  });

  const post = Effect.fn("OpenBot.messagingPost")(function* (
    connectionId: string,
    placeId: string,
    markdown: string,
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const conn = connections.find((c) => c.id === connectionId);
    if (!conn) return { failure: "gone" };
    if (!conn.enabled) return { failure: "not-running" };
    const target = placeId || conn.defaultChatId || "";
    if (!target) return { failure: "refused" };

    switch (conn.platform) {
      case "telegram": {
        const response = yield* Effect.tryPromise({
          try: () =>
            httpFetch(`https://api.telegram.org/bot${conn.token}/sendMessage`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: encodeJsonUnknown({ chat_id: target, text: markdown }),
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        return postResult(Boolean(response?.ok), response?.status);
      }
      case "discord":
        return yield* sendDiscord(connectionId, {
          action: "post",
          channelId: target,
          text: markdown,
        });
      case "slack":
        return yield* sendSlack(connectionId, {
          action: "post",
          channelId: target,
          text: markdown,
        });
      case "whatsapp": {
        if (!conn.phoneNumberId) return { failure: "refused" };
        const response = yield* Effect.tryPromise({
          try: () =>
            httpFetch(
              `https://graph.facebook.com/v21.0/${encodeURIComponent(conn.phoneNumberId!)}/messages`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${conn.token}`,
                  "Content-Type": "application/json",
                },
                body: encodeJsonUnknown({
                  messaging_product: "whatsapp",
                  to: target,
                  type: "text",
                  text: { body: markdown.slice(0, 4096) },
                }),
              },
            ),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        return postResult(Boolean(response?.ok), response?.status);
      }
    }
  });

  const receiveSlackWebhook = Effect.fn("OpenBot.messagingSlackWebhook")(function* (
    connectionId: string,
    rawBody: Uint8Array,
    headers: Readonly<Record<string, string>>,
  ) {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "slack");
    if (!conn) return { status: 404 as const, body: null as Record<string, unknown> | null };
    const nowMs = yield* Clock.currentTimeMillis;
    if (
      conn.signingSecret &&
      !verifySlackSignature(
        conn.signingSecret,
        headers["x-slack-request-timestamp"],
        rawBody,
        headers["x-slack-signature"],
        nowMs,
      )
    ) {
      return { status: 401 as const, body: null };
    }
    const payload = yield* Effect.try({
      try: () => parseJsonUnknown(Buffer.from(rawBody).toString("utf8")) as Record<string, unknown>,
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!payload) return { status: 400 as const, body: null };
    if (payload.type === "url_verification" && typeof payload.challenge === "string") {
      return { status: 200 as const, body: { challenge: payload.challenge } };
    }
    if (!conn.enabled) return { status: 200 as const, body: { ok: true } };
    const event = payload.event as Record<string, unknown> | undefined;
    if (
      event &&
      (event.type === "app_mention" || event.type === "message") &&
      typeof event.text === "string" &&
      !event.bot_id
    ) {
      const channelId = String(event.channel ?? "");
      const text = event.text;
      const authorId = String(event.user ?? "slack-user");
      const ts = String(event.ts ?? "");
      const threadTs = String(event.thread_ts ?? ts);
      if (hooks.onSlackMention) {
        yield* hooks
          .onSlackMention({
            connectionId: conn.id,
            workspaceName: conn.accountLabel ?? conn.name,
            channelId,
            channelName: channelId,
            messageId: ts,
            threadId: threadTs,
            authorId,
            authorName: authorId,
            text,
            files: [],
            receivedAt: DateTime.formatIso(yield* DateTime.now),
          })
          .pipe(Effect.ignore);
      }
      if (hooks.onInboundMessage) {
        yield* hooks
          .onInboundMessage({
            connectionId: conn.id,
            platform: "slack",
            chatId: channelId,
            senderName: authorId,
            text,
            botId: conn.botId,
            channelId: conn.channelId,
          })
          .pipe(Effect.ignore);
      }
    }
    return { status: 200 as const, body: { ok: true } };
  });

  const receiveTelegramWebhook = Effect.fn("OpenBot.messagingTelegramWebhook")(function* (
    connectionId: string,
    rawBody: Uint8Array,
    secretTokenHeader: string | undefined,
  ) {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "telegram");
    if (!conn) return { status: 404 as const };
    if (conn.signingSecret && secretTokenHeader !== conn.signingSecret) {
      return { status: 401 as const };
    }
    if (!conn.enabled) return { status: 200 as const };
    const payload = yield* Effect.try({
      try: () => parseJsonUnknown(Buffer.from(rawBody).toString("utf8")) as Record<string, unknown>,
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    const message = payload?.message as Record<string, unknown> | undefined;
    if (message && typeof message.text === "string") {
      const chat = message.chat as Record<string, unknown> | undefined;
      const from = message.from as Record<string, unknown> | undefined;
      const chatId = String(chat?.id ?? "");
      const senderName = String(from?.username ?? from?.first_name ?? "telegram-user");
      if (hooks.onTelegramMention) {
        yield* hooks
          .onTelegramMention({
            connectionId: conn.id,
            chatName: String(chat?.title ?? chat?.username ?? chatId),
            chatId,
            threadKey: String(message.message_thread_id ?? chatId),
            messageId: String(message.message_id ?? ""),
            authorId: String(from?.id ?? ""),
            authorName: senderName,
            text: message.text,
            receivedAt: DateTime.formatIso(yield* DateTime.now),
          })
          .pipe(Effect.ignore);
      }
      if (hooks.onInboundMessage) {
        yield* hooks
          .onInboundMessage({
            connectionId: conn.id,
            platform: "telegram",
            chatId,
            senderName,
            text: message.text,
            botId: conn.botId,
            channelId: conn.channelId,
          })
          .pipe(Effect.ignore);
      }
    }
    return { status: 200 as const };
  });

  const verifyWhatsAppChallenge = (
    connectionId: string,
    mode: string | null,
    verifyToken: string | null,
    challenge: string | null,
  ): string | null => {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "whatsapp");
    if (!conn || !conn.verifyToken) return null;
    if (mode === "subscribe" && verifyToken === conn.verifyToken && challenge) {
      return challenge;
    }
    return null;
  };

  const receiveWhatsAppWebhook = Effect.fn("OpenBot.messagingWhatsAppWebhook")(function* (
    connectionId: string,
    rawBody: Uint8Array,
    signatureHeader: string | undefined,
  ) {
    const conn = connections.find((c) => c.id === connectionId && c.platform === "whatsapp");
    if (!conn) return { status: 404 as const };
    if (conn.signingSecret) {
      const expected = `sha256=${NodeCrypto.createHmac("sha256", conn.signingSecret).update(rawBody).digest("hex")}`;
      const a = Buffer.from(expected, "utf8");
      const b = Buffer.from(signatureHeader ?? "", "utf8");
      if (a.length !== b.length || !NodeCrypto.timingSafeEqual(a, b)) {
        return { status: 401 as const };
      }
    }
    if (!conn.enabled) return { status: 200 as const };
    const payload = yield* Effect.try({
      try: () =>
        parseJsonUnknown(Buffer.from(rawBody).toString("utf8")) as {
          entry?: Array<{
            changes?: Array<{
              value?: {
                messages?: Array<{ from?: string; text?: { body?: string } }>;
              };
            }>;
          }>;
        },
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    for (const entry of payload?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const msg of change.value?.messages ?? []) {
          if (msg.from && msg.text?.body && hooks.onInboundMessage) {
            yield* hooks
              .onInboundMessage({
                connectionId: conn.id,
                platform: "whatsapp",
                chatId: msg.from,
                senderName: msg.from,
                text: msg.text.body,
                botId: conn.botId,
                channelId: conn.channelId,
              })
              .pipe(Effect.ignore);
          }
        }
      }
    }
    return { status: 200 as const };
  });

  const action = Effect.fn("OpenBot.messagingAction")(function* (
    input: OpenBotMessagingAction,
  ): Effect.fn.Return<OpenBotMessagingResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "connect": {
            const token = input.token.trim();
            const phoneNumberId = input.phoneNumberId?.trim() || null;
            const accountLabel = yield* verifyCredentials({
              platform: input.platform,
              token,
              phoneNumberId,
            });
            const id = `msg-${(yield* random.uuidV4()).slice(0, 12)}`;
            const entry: StoredConnection = {
              id,
              platform: input.platform,
              name: input.name.trim(),
              token,
              signingSecret: input.signingSecret?.trim() || null,
              phoneNumberId,
              verifyToken: input.verifyToken?.trim() || null,
              enabled: true,
              accountLabel,
              botId: input.botId ?? null,
              channelId: input.channelId ?? null,
              defaultChatId: input.defaultChatId?.trim() || null,
              error: null,
              updatedAt: DateTime.formatIso(yield* DateTime.now),
            };
            yield* persist([...connections, entry]).pipe(
              Effect.mapError(() => refused("Could not save messaging connection.")),
            );
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "update": {
            const existing = connections.find((c) => c.id === input.id);
            if (!existing) {
              return yield* new OpenBotChannelError({
                reason: "not-found",
                message: "Messaging connection not found.",
              });
            }
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            const next = connections.map((c) =>
              c.id === input.id
                ? {
                    ...c,
                    name: input.name !== undefined ? input.name.trim() : c.name,
                    enabled: input.enabled ?? c.enabled,
                    botId: input.botId !== undefined ? input.botId : c.botId,
                    channelId: input.channelId !== undefined ? input.channelId : c.channelId,
                    defaultChatId:
                      input.defaultChatId !== undefined
                        ? input.defaultChatId?.trim() || null
                        : c.defaultChatId,
                    updatedAt: nowIso,
                  }
                : c,
            );
            yield* persist(next).pipe(
              Effect.mapError(() => refused("Could not update messaging connection.")),
            );
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "disconnect": {
            const next = connections.filter((c) => c.id !== input.id);
            yield* persist(next).pipe(
              Effect.mapError(() => refused("Could not remove messaging connection.")),
            );
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "send": {
            const sent = yield* post(input.connectionId, input.placeId, input.text);
            if ("failure" in sent) {
              return yield* refused(`Could not send external message (${sent.failure}).`);
            }
            return { _tag: "sent" as const, posted: true };
          }
        }
      }),
    );
  });

  const telegramUpdateOffsets = new Map<string, number>();

  const pollTelegramOnce = Effect.fn("OpenBot.messagingPollTelegram")(function* () {
    const pollingConnections = connections.filter(
      (c) => c.platform === "telegram" && c.enabled && !c.signingSecret,
    );
    for (const conn of pollingConnections) {
      const offset = telegramUpdateOffsets.get(conn.id);
      const url = `https://api.telegram.org/bot${conn.token}/getUpdates?limit=25&timeout=0${
        offset !== undefined ? `&offset=${offset}` : ""
      }`;
      const response = yield* Effect.tryPromise({
        try: () => httpFetch(url),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!response?.ok) continue;
      const body = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null))) as {
        ok?: boolean;
        result?: Array<{ update_id?: number; message?: Record<string, unknown> }>;
      } | null;
      if (!body?.ok || !Array.isArray(body.result)) continue;
      for (const update of body.result) {
        if (typeof update.update_id === "number") {
          const prev = telegramUpdateOffsets.get(conn.id) ?? 0;
          if (update.update_id + 1 > prev) {
            telegramUpdateOffsets.set(conn.id, update.update_id + 1);
          }
        }
        const message = update.message;
        if (message && typeof message.text === "string") {
          const chat = message.chat as Record<string, unknown> | undefined;
          const from = message.from as Record<string, unknown> | undefined;
          const chatId = String(chat?.id ?? "");
          const senderName = String(from?.username ?? from?.first_name ?? "telegram-user");
          if (hooks.onTelegramMention) {
            yield* hooks
              .onTelegramMention({
                connectionId: conn.id,
                chatName: String(chat?.title ?? chat?.username ?? chatId),
                chatId,
                threadKey: String(message.message_thread_id ?? chatId),
                messageId: String(message.message_id ?? ""),
                authorId: String(from?.id ?? ""),
                authorName: senderName,
                text: message.text,
                receivedAt: DateTime.formatIso(yield* DateTime.now),
              })
              .pipe(Effect.ignore);
          }
          if (hooks.onInboundMessage) {
            yield* hooks
              .onInboundMessage({
                connectionId: conn.id,
                platform: "telegram",
                chatId,
                senderName,
                text: message.text,
                botId: conn.botId,
                channelId: conn.channelId,
              })
              .pipe(Effect.ignore);
          }
        }
      }
    }
  });

  return {
    snapshot,
    action,
    connectionOn: (connectionId: string) =>
      connections.some((c) => c.id === connectionId && c.enabled && !c.error),
    post,
    telegramSend: sendTelegram,
    discordSend: sendDiscord,
    slackSend: sendSlack,
    pollTelegramOnce,
    receiveSlackWebhook,
    receiveTelegramWebhook,
    verifyWhatsAppChallenge,
    receiveWhatsAppWebhook,
  };
});
