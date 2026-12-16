// oxlint-disable effecttsgo/node-builtin-import -- Slack/WhatsApp webhook HMAC verification requires node:crypto.
import * as NodeCrypto from "node:crypto";
import {
  OpenBotChannelError,
  type OpenBotMessagingAction,
  type OpenBotMessagingAttachment,
  type OpenBotMessagingConnection,
  type OpenBotMessagingLiveStatus,
  type OpenBotMessagingPlatform,
  type OpenBotMessagingResult,
  type OpenBotMessagingSnapshot,
  type OpenBotWhatsAppMode,
} from "@t3tools/contracts";
import type {
  MessagingDiscordMention,
  MessagingDiscordSend,
  MessagingPostFailure,
  MessagingSlackMention,
  MessagingSlackSend,
  MessagingTelegramMention,
  MessagingTelegramSend,
} from "@t3tools/openbot-vendor";
import {
  answersEveryMessage,
  downloadWhatsAppMedia,
  fetchLatestWaWebVersion,
  freshUpsert,
  isJidGroup,
  isReadOnlyChat,
  jidNormalizedUser,
  makeOpenBotSignalRepository,
  makeWASocket,
  maskedNumber,
  newStoreKey,
  userJid,
  type WAMessage,
  type WAVersion,
  type WhatsAppConnectionHandle,
  WhatsAppRuntime,
  type WhatsAppSenderRules,
  type WhatsAppSessionState,
  type WhatsAppSocketFactory,
  whatsAppChunks,
  whatsAppDedupKey,
  whatsAppIdentity,
  whatsAppInbound,
} from "@t3tools/openbot-vendor/whatsapp";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
const DEFAULT_SLACK_API_BASE_URL = "https://slack.com/api";
// GUILDS (1) | GUILD_MESSAGES (512) | DIRECT_MESSAGES (4096) | MESSAGE_CONTENT (32768)
const DISCORD_GATEWAY_INTENTS = 37377;
const DISCORD_FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const SLACK_FATAL_AUTH_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

interface StoredConnection {
  readonly id: string;
  readonly platform: OpenBotMessagingPlatform;
  readonly name: string;
  readonly token: string;
  readonly appToken?: string | null;
  readonly gatewayEnabled?: boolean;
  readonly signingSecret: string | null;
  readonly phoneNumberId: string | null;
  readonly verifyToken: string | null;
  readonly whatsappMode?: OpenBotWhatsAppMode;
  readonly whatsappPhoneNumber?: string | null;
  readonly everyMessage?: boolean;
  readonly readOnly?: boolean;
  readonly statusReactions?: boolean;
  readonly workingMessage?: boolean;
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
  readonly attachments?: ReadonlyArray<OpenBotMessagingAttachment>;
}

export interface BotMessagingHooks {
  readonly changed: () => void;
  readonly onSlackMention?: (mention: MessagingSlackMention) => Effect.Effect<void>;
  readonly onTelegramMention?: (mention: MessagingTelegramMention) => Effect.Effect<void>;
  readonly onDiscordMention?: (mention: MessagingDiscordMention) => Effect.Effect<void>;
  readonly onInboundMessage?: (message: InboundExternalMessage) => Effect.Effect<void>;
  readonly httpFetch?: typeof fetch;
  readonly discordGatewayUrl?: string;
  readonly slackApiBaseUrl?: string;
  readonly createWebSocket?: (url: string) => WebSocket;
  readonly whatsappCreateSocket?: WhatsAppSocketFactory;
  readonly whatsappFetchVersion?: () => Promise<WAVersion | null>;
  readonly whatsappNow?: () => number;
}

const WHATSAPP_VERSION_TIMEOUT_MS = 5_000;
const WHATSAPP_MEDIA_MAX_BYTES = 16 * 1024 * 1024;
const WHATSAPP_SEEN_LIMIT = 2_000;

interface PersonalWhatsAppState {
  status: OpenBotMessagingLiveStatus;
  qr: string | null;
  pairingCode: string | null;
  phoneNumber: string | null;
  handle: WhatsAppConnectionHandle | null;
  unsubscribe: Array<() => void>;
  seen: Set<string>;
}

type WhatsAppQueueEvent =
  | {
      readonly _tag: "upsert";
      readonly connectionId: string;
      readonly messages: readonly WAMessage[];
      readonly type: string;
    }
  | {
      readonly _tag: "linked";
      readonly connectionId: string;
      readonly phoneNumber: string;
      readonly accountLabel: string;
    }
  | {
      readonly _tag: "requestPairingCode";
      readonly connectionId: string;
      readonly phoneNumber: string;
    };

const mapWhatsAppSessionState = (state: WhatsAppSessionState): OpenBotMessagingLiveStatus => {
  switch (state) {
    case "connecting":
      return "connecting";
    case "open":
      return "connected";
    case "reconnecting":
    case "unreachable":
      return "reconnecting";
    case "failing":
    case "logged_out":
    case "replaced":
      return "error";
    case "stopped":
      return "disconnected";
  }
};

const normalizeWhatsAppJid = (target: string): string => {
  const trimmed = target.trim();
  if (trimmed.includes("@")) return jidNormalizedUser(trimmed);
  const digits = trimmed.replace(/[^0-9]/gu, "");
  return digits ? userJid(digits) : trimmed;
};

const buildWhatsAppRules = (
  conn: StoredConnection,
  rawChatJid: string,
  contactNumber?: string | null,
): WhatsAppSenderRules => {
  const normalized = normalizeWhatsAppJid(rawChatJid);
  const isGroup = Boolean(isJidGroup(normalized));
  const number =
    contactNumber ?? (isGroup ? null : (normalized.split("@")[0]?.split(":")[0] ?? null));
  const contacts = new Map<string, string>();
  const groups = new Set<string>();
  const readOnly = new Set<string>();
  const everyMessage = new Set<string>();

  if (isGroup) {
    groups.add(normalized);
    if (conn.readOnly) {
      readOnly.add(normalized);
    } else if (conn.everyMessage) {
      everyMessage.add(normalized);
    }
  } else if (number) {
    contacts.set(number, "");
    if (conn.readOnly) {
      readOnly.add(number);
    }
  }

  return {
    ownNumber: true,
    contacts,
    groups,
    readOnly,
    everyMessage,
  };
};

const fetchDefaultWaWebVersion = async (): Promise<WAVersion | null> => {
  const result = await fetchLatestWaWebVersion({
    signal: AbortSignal.timeout(WHATSAPP_VERSION_TIMEOUT_MS),
  });
  return result.isLatest ? result.version : null;
};

type SocketEvent =
  | { readonly _tag: "open" }
  | { readonly _tag: "message"; readonly data: string }
  | { readonly _tag: "close"; readonly code: number; readonly reason: string }
  | { readonly _tag: "error" };

type MentionInboundFile = MessagingDiscordMention["files"][number];

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

const verifySlackSignature = (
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

const decodeBase64Bytes = (dataBase64: string): Uint8Array<ArrayBuffer> => {
  const commaIdx = dataBase64.indexOf(",");
  const raw =
    dataBase64.startsWith("data:") && commaIdx >= 0 ? dataBase64.slice(commaIdx + 1) : dataBase64;
  const decoded = Buffer.from(raw, "base64");
  const out = new Uint8Array(new ArrayBuffer(decoded.byteLength));
  out.set(decoded);
  return out;
};

const formatInboundTextWithAttachments = (
  text: string,
  attachments: ReadonlyArray<OpenBotMessagingAttachment>,
): string => {
  if (attachments.length === 0) return text;
  const lines = attachments.map((att) =>
    att.url
      ? `[Attachment: ${att.name} (${att.mimeType}) ${att.url}]`
      : `[Attachment: ${att.name} (${att.mimeType})]`,
  );
  return text.trim() ? `${text}\n${lines.join("\n")}` : lines.join("\n");
};

const decodeSocketMessageData = (data: unknown): string => {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return String(data);
};

const sendSocketJson = (ws: WebSocket, payload: unknown): boolean => {
  if (ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(encodeJsonUnknown(payload));
    return true;
  } catch {
    return false;
  }
};

const closeSocketSafely = (ws: WebSocket, code: number, reason: string): void => {
  try {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(code, reason);
    }
  } catch {
    // ignore close errors during teardown
  }
};

const normalizeDiscordGatewayUrl = (url: string): string => {
  if (url.includes("?")) return url;
  return `${url.replace(/\/+$/u, "")}/?v=10&encoding=json`;
};

const reconnectDelayMs = (attempt: number): number => {
  const steps = [250, 1_000, 2_000, 5_000, 15_000] as const;
  return steps[Math.min(attempt, steps.length - 1)] ?? 5_000;
};

const openManagedSocket = Effect.fn("OpenBot.messagingOpenSocket")(function* (
  url: string,
  createWebSocket: (url: string) => WebSocket,
) {
  const events = yield* Queue.unbounded<SocketEvent, Cause.Done>();
  const ws = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const socket = createWebSocket(url);
      const onOpen = () => {
        Queue.offerUnsafe(events, { _tag: "open" });
      };
      const onMessage = (event: MessageEvent) => {
        Queue.offerUnsafe(events, {
          _tag: "message",
          data: decodeSocketMessageData(event.data),
        });
      };
      const onClose = (event: CloseEvent) => {
        Queue.offerUnsafe(events, {
          _tag: "close",
          code: event.code,
          reason: event.reason ?? "",
        });
      };
      const onError = () => {
        Queue.offerUnsafe(events, { _tag: "error" });
      };
      socket.addEventListener("open", onOpen);
      socket.addEventListener("message", onMessage);
      socket.addEventListener("close", onClose);
      socket.addEventListener("error", onError);
      return { socket, onOpen, onMessage, onClose, onError };
    }),
    ({ socket, onOpen, onMessage, onClose, onError }) =>
      Effect.sync(() => {
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("message", onMessage);
        socket.removeEventListener("close", onClose);
        socket.removeEventListener("error", onError);
        closeSocketSafely(socket, 1000, "shutdown");
        Queue.endUnsafe(events);
      }),
  );
  return { ws: ws.socket, events };
});

export const makeBotMessaging = Effect.fn("OpenBot.messaging")(function* (
  stateDir: string,
  hooks: BotMessagingHooks,
) {
  const scope = yield* Scope.Scope;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-messaging-key", 32);
  const cipher = routineCipher(key);
  const filePath = path.join(stateDir, "openbot-messaging.json");
  const httpFetch = hooks.httpFetch ?? fetch;
  const slackApiBaseUrl = (hooks.slackApiBaseUrl ?? DEFAULT_SLACK_API_BASE_URL).replace(
    /\/+$/u,
    "",
  );
  const discordGatewayUrl = hooks.discordGatewayUrl ?? DEFAULT_DISCORD_GATEWAY_URL;
  const createWebSocket = hooks.createWebSocket ?? ((url: string) => new WebSocket(url));
  const lock = Semaphore.makeUnsafe(1);

  let connections: StoredConnection[] = [];
  const discordGatewayStatuses = new Map<string, OpenBotMessagingLiveStatus>();
  const slackSocketStatuses = new Map<string, OpenBotMessagingLiveStatus>();
  const personalWhatsApp = new Map<string, PersonalWhatsAppState>();
  const liveFibers = new Map<string, Fiber.Fiber<void>>();
  const activeSignatures = new Map<string, string>();

  let closing = false;
  const inFlightVersionFetches = new Set<Promise<WAVersion | null>>();
  const safeFetchVersion = (): Promise<WAVersion | null> => {
    if (closing) return Promise.resolve(null);
    const rawFetch = hooks.whatsappFetchVersion ?? fetchDefaultWaWebVersion;
    const pending = rawFetch()
      .then((version) => {
        if (closing) return null;
        for (const state of personalWhatsApp.values()) {
          if (state.handle !== null) return version;
        }
        return null;
      })
      .catch(() => null);
    inFlightVersionFetches.add(pending);
    void pending.finally(() => {
      inFlightVersionFetches.delete(pending);
    });
    return pending;
  };

  const whatsappRuntime = new WhatsAppRuntime({
    root: path.join(stateDir, "openbot-whatsapp"),
    createSocket: hooks.whatsappCreateSocket ?? (makeWASocket as unknown as WhatsAppSocketFactory),
    makeSignalRepository: makeOpenBotSignalRepository,
    fetchVersion: safeFetchVersion,
    ...(hooks.whatsappNow ? { now: hooks.whatsappNow } : {}),
  });

  whatsappRuntime.setPolicy({
    rules: (workspaceId) => {
      const conn = connections.find(
        (c) =>
          c.platform === "whatsapp" &&
          (c.whatsappMode ?? "cloud") === "personal" &&
          (c.whatsappPhoneNumber === workspaceId ||
            personalWhatsApp.get(c.id)?.phoneNumber === workspaceId),
      );
      if (!conn?.readOnly) {
        return {
          ownNumber: true,
          contacts: new Map(),
          groups: new Set(),
          readOnly: new Set(),
          everyMessage: new Set(),
        };
      }
      return {
        ownNumber: true,
        contacts: new Map(),
        groups: new Set(),
        readOnly: new Set(conn.defaultChatId ? [normalizeWhatsAppJid(conn.defaultChatId)] : []),
        everyMessage: new Set(),
      };
    },
    pairing: () => null,
    history: () => null,
  });

  const whatsappEvents = yield* Queue.unbounded<WhatsAppQueueEvent>();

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

  const toPublic = (connection: StoredConnection): OpenBotMessagingConnection => {
    const whatsappMode: OpenBotWhatsAppMode = connection.whatsappMode ?? "cloud";
    const base = {
      id: connection.id,
      platform: connection.platform,
      name: connection.name,
      state: connection.error
        ? ("error" as const)
        : connection.enabled
          ? ("connected" as const)
          : ("disconnected" as const),
      enabled: connection.enabled,
      accountLabel: connection.accountLabel,
      botId: connection.botId,
      channelId: connection.channelId,
      defaultChatId: connection.defaultChatId,
      webhookPath:
        connection.platform === "whatsapp" && whatsappMode === "personal"
          ? null
          : webhookPathFor(connection.platform, connection.id),
      error: connection.error,
      updatedAt: connection.updatedAt,
    };
    if (connection.platform === "discord") {
      const gatewayEnabled = connection.gatewayEnabled !== false;
      const gatewayStatus: OpenBotMessagingLiveStatus =
        discordGatewayStatuses.get(connection.id) ??
        (connection.enabled && gatewayEnabled ? "connecting" : "disconnected");
      return { ...base, gatewayEnabled, gatewayStatus };
    }
    if (connection.platform === "slack") {
      const socketModeEnabled = Boolean(connection.appToken);
      const socketModeStatus: OpenBotMessagingLiveStatus = socketModeEnabled
        ? (slackSocketStatuses.get(connection.id) ??
          (connection.enabled ? "connecting" : "disconnected"))
        : "idle";
      return { ...base, socketModeEnabled, socketModeStatus };
    }
    if (connection.platform === "whatsapp") {
      const live = personalWhatsApp.get(connection.id);
      const commonWhatsApp = {
        whatsappMode,
        everyMessage: connection.everyMessage ?? false,
        readOnly: connection.readOnly ?? false,
        statusReactions: connection.statusReactions !== false,
        workingMessage: connection.workingMessage !== false,
      };
      if (whatsappMode === "personal") {
        return {
          ...base,
          ...commonWhatsApp,
          whatsappQr: live?.qr ?? null,
          whatsappPairingCode: live?.pairingCode ?? null,
          whatsappStatus: live?.status ?? "idle",
          whatsappPhoneNumber: live?.phoneNumber ?? connection.whatsappPhoneNumber ?? null,
        };
      }
      return { ...base, ...commonWhatsApp };
    }
    return base;
  };

  const setDiscordStatus = (connectionId: string, status: OpenBotMessagingLiveStatus) => {
    if (discordGatewayStatuses.get(connectionId) === status) return;
    discordGatewayStatuses.set(connectionId, status);
    hooks.changed();
  };

  const setSlackStatus = (connectionId: string, status: OpenBotMessagingLiveStatus) => {
    if (slackSocketStatuses.get(connectionId) === status) return;
    slackSocketStatuses.set(connectionId, status);
    hooks.changed();
  };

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
          httpFetch(`${slackApiBaseUrl}/auth.test`, {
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
        ? `${slackApiBaseUrl}/reactions.add`
        : `${slackApiBaseUrl}/chat.postMessage`;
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

  const sendTelegramWithAttachments = Effect.fn("OpenBot.messagingTelegramSendAttachments")(
    function* (
      conn: StoredConnection,
      target: string,
      markdown: string,
      attachments: ReadonlyArray<OpenBotMessagingAttachment>,
    ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
      let caption = markdown.trim();
      if (caption.length > 1024) {
        const textRes = yield* Effect.tryPromise({
          try: () =>
            httpFetch(`https://api.telegram.org/bot${conn.token}/sendMessage`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: encodeJsonUnknown({ chat_id: target, text: caption }),
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (!textRes?.ok) return postResult(false, textRes?.status);
        caption = "";
      }

      for (let i = 0; i < attachments.length; i += 1) {
        const att = attachments[i]!;
        const isImage = att.mimeType.startsWith("image/");
        const method = isImage ? "sendPhoto" : "sendDocument";
        const field = isImage ? "photo" : "document";
        const form = new FormData();
        form.set("chat_id", target);
        if (i === 0 && caption) form.set("caption", caption);
        if (att.dataBase64) {
          const bytes = decodeBase64Bytes(att.dataBase64);
          form.set(field, new Blob([bytes], { type: att.mimeType }), att.name);
        } else if (att.url) {
          form.set(field, att.url);
        } else {
          continue;
        }
        const response = yield* Effect.tryPromise({
          try: () =>
            httpFetch(`https://api.telegram.org/bot${conn.token}/${method}`, {
              method: "POST",
              body: form,
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (!response?.ok) return postResult(false, response?.status);
      }
      return { posted: true };
    },
  );

  const sendDiscordWithAttachments = Effect.fn("OpenBot.messagingDiscordSendAttachments")(
    function* (
      conn: StoredConnection,
      target: string,
      markdown: string,
      attachments: ReadonlyArray<OpenBotMessagingAttachment>,
    ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
      const binaryAttachments = attachments.filter((att) => Boolean(att.dataBase64));
      const linkLines = attachments
        .filter((att) => !att.dataBase64 && Boolean(att.url))
        .map((att) => `[${att.name}](${att.url})`);
      const content = [markdown.trim(), ...linkLines].filter(Boolean).join("\n").slice(0, 2000);

      if (binaryAttachments.length === 0) {
        return yield* sendDiscord(conn.id, {
          action: "post",
          channelId: target,
          text: content || markdown,
        });
      }

      const form = new FormData();
      form.set(
        "payload_json",
        encodeJsonUnknown({
          ...(content ? { content } : {}),
          attachments: binaryAttachments.map((att, idx) => ({ id: idx, filename: att.name })),
        }),
      );
      for (let idx = 0; idx < binaryAttachments.length; idx += 1) {
        const att = binaryAttachments[idx]!;
        const bytes = decodeBase64Bytes(att.dataBase64!);
        form.set(`files[${idx}]`, new Blob([bytes], { type: att.mimeType }), att.name);
      }
      const response = yield* Effect.tryPromise({
        try: () =>
          httpFetch(`https://discord.com/api/v10/channels/${encodeURIComponent(target)}/messages`, {
            method: "POST",
            headers: { Authorization: `Bot ${conn.token}` },
            body: form,
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      return postResult(Boolean(response?.ok), response?.status);
    },
  );

  const sendSlackWithAttachments = Effect.fn("OpenBot.messagingSlackSendAttachments")(function* (
    conn: StoredConnection,
    target: string,
    markdown: string,
    attachments: ReadonlyArray<OpenBotMessagingAttachment>,
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const binaryAttachments = attachments.filter((att) => Boolean(att.dataBase64));
    const linkLines = attachments
      .filter((att) => !att.dataBase64 && Boolean(att.url))
      .map((att) => `<${att.url}|${att.name}>`);
    const combinedText = [markdown.trim(), ...linkLines].filter(Boolean).join("\n");

    if (binaryAttachments.length === 0) {
      return yield* sendSlack(conn.id, {
        action: "post",
        channelId: target,
        text: combinedText || markdown,
      });
    }

    const uploadedFiles: Array<{ id: string; title: string }> = [];
    for (const att of binaryAttachments) {
      const bytes = decodeBase64Bytes(att.dataBase64!);
      const params = new URLSearchParams({
        filename: att.name,
        length: String(bytes.byteLength),
      });
      const urlResp = yield* Effect.tryPromise({
        try: () =>
          httpFetch(`${slackApiBaseUrl}/files.getUploadURLExternal`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${conn.token}`,
              "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
            },
            body: params,
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!urlResp?.ok) return postResult(false, urlResp?.status);
      const urlJson = (yield* Effect.tryPromise({
        try: () => urlResp.json(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null))) as {
        ok?: boolean;
        upload_url?: string;
        file_id?: string;
      } | null;
      if (!urlJson?.ok || !urlJson.upload_url || !urlJson.file_id) {
        return postResult(false, urlResp.status);
      }

      const uploadResp = yield* Effect.tryPromise({
        try: () =>
          httpFetch(urlJson.upload_url!, {
            method: "POST",
            headers: { "Content-Type": att.mimeType || "application/octet-stream" },
            body: bytes,
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!uploadResp?.ok) return postResult(false, uploadResp?.status);
      uploadedFiles.push({ id: urlJson.file_id, title: att.name });
    }

    const completeResp = yield* Effect.tryPromise({
      try: () =>
        httpFetch(`${slackApiBaseUrl}/files.completeUploadExternal`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${conn.token}`,
            "Content-Type": "application/json",
          },
          body: encodeJsonUnknown({
            files: uploadedFiles,
            channel_id: target,
            ...(combinedText ? { initial_comment: combinedText } : {}),
          }),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!completeResp?.ok) return postResult(false, completeResp?.status);
    const completeJson = (yield* Effect.tryPromise({
      try: () => completeResp.json(),
      catch: () => ({ ok: false }),
    }).pipe(Effect.orElseSucceed(() => ({ ok: false })))) as { ok?: boolean };
    return postResult(completeJson.ok === true, completeResp.status);
  });

  const sendWhatsAppWithAttachments = Effect.fn("OpenBot.messagingWhatsAppSendAttachments")(
    function* (
      conn: StoredConnection,
      target: string,
      markdown: string,
      attachments: ReadonlyArray<OpenBotMessagingAttachment>,
    ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
      if (!conn.phoneNumberId) return { failure: "refused" };
      const caption = markdown.trim().slice(0, 1024);

      for (let i = 0; i < attachments.length; i += 1) {
        const att = attachments[i]!;
        const isImage = att.mimeType.startsWith("image/");
        let mediaId: string | null = null;
        if (att.dataBase64 && !att.url) {
          const form = new FormData();
          form.set("messaging_product", "whatsapp");
          form.set("type", att.mimeType);
          form.set(
            "file",
            new Blob([decodeBase64Bytes(att.dataBase64)], { type: att.mimeType }),
            att.name,
          );
          const mediaResp = yield* Effect.tryPromise({
            try: () =>
              httpFetch(
                `https://graph.facebook.com/v21.0/${encodeURIComponent(conn.phoneNumberId!)}/media`,
                {
                  method: "POST",
                  headers: { Authorization: `Bearer ${conn.token}` },
                  body: form,
                },
              ),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (!mediaResp?.ok) return postResult(false, mediaResp?.status);
          const mediaJson = (yield* Effect.tryPromise({
            try: () => mediaResp.json(),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null))) as { id?: string } | null;
          mediaId = mediaJson?.id ?? null;
          if (!mediaId) return postResult(false, mediaResp.status);
        }

        const mediaPayload: Record<string, unknown> = mediaId
          ? { id: mediaId }
          : att.url
            ? { link: att.url }
            : {};
        if (!mediaPayload.id && !mediaPayload.link) continue;
        if (i === 0 && caption) mediaPayload.caption = caption;
        if (!isImage) mediaPayload.filename = att.name;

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
                  type: isImage ? "image" : "document",
                  [isImage ? "image" : "document"]: mediaPayload,
                }),
              },
            ),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (!response?.ok) return postResult(false, response?.status);
      }
      return { posted: true };
    },
  );

  const sendPersonalWhatsApp = Effect.fn("OpenBot.messagingWhatsAppPersonalSend")(function* (
    conn: StoredConnection,
    target: string,
    markdown: string,
    attachments: ReadonlyArray<OpenBotMessagingAttachment>,
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const targetJid = normalizeWhatsAppJid(target);
    const rules = buildWhatsAppRules(conn, targetJid);
    if (conn.readOnly || isReadOnlyChat(rules, targetJid)) {
      return { failure: "refused" };
    }
    const handle = personalWhatsApp.get(conn.id)?.handle ?? whatsappRuntime.get(conn.id);
    if (!handle || !handle.session.socket()) {
      return { failure: "not-running" };
    }

    const chunks = markdown.trim() ? whatsAppChunks(markdown) : [];
    const sendContent = (
      content: Parameters<typeof handle.session.send>[1],
    ): Effect.Effect<{ posted: true } | { failure: MessagingPostFailure }> =>
      handle.session.send(targetJid, content).pipe(
        Effect.as({ posted: true as const }),
        Effect.catch((err) => {
          const message = err.cause instanceof Error ? err.cause.message : "";
          const failure: MessagingPostFailure =
            message === "place_read_only" || message === "place_not_allowed"
              ? "refused"
              : message === "not_connected"
                ? "not-running"
                : "unknown";
          return Effect.succeed({ failure });
        }),
      );

    if (attachments.length > 0) {
      let caption = "";
      if (chunks.length === 1 && (chunks[0]?.length ?? 0) <= 1024) {
        caption = chunks[0] ?? "";
      } else {
        for (const chunk of chunks) {
          if (!chunk) continue;
          const res = yield* sendContent({ text: chunk });
          if ("failure" in res) return res;
        }
      }

      for (let i = 0; i < attachments.length; i += 1) {
        const att = attachments[i]!;
        const isImage = att.mimeType.startsWith("image/");
        const attCaption = i === 0 && caption ? caption : undefined;
        let content: Parameters<typeof handle.session.send>[1] | null = null;
        if (att.dataBase64) {
          const buffer = Buffer.from(decodeBase64Bytes(att.dataBase64));
          content = isImage
            ? {
                image: buffer,
                mimetype: att.mimeType,
                ...(attCaption ? { caption: attCaption } : {}),
              }
            : {
                document: buffer,
                fileName: att.name.slice(0, 255) || "file",
                mimetype: att.mimeType,
                ...(attCaption ? { caption: attCaption } : {}),
              };
        } else if (att.url) {
          content = isImage
            ? {
                image: { url: att.url },
                mimetype: att.mimeType,
                ...(attCaption ? { caption: attCaption } : {}),
              }
            : {
                document: { url: att.url },
                fileName: att.name.slice(0, 255) || "file",
                mimetype: att.mimeType,
                ...(attCaption ? { caption: attCaption } : {}),
              };
        }
        if (!content) continue;
        const res = yield* sendContent(content);
        if ("failure" in res) return res;
      }
      return { posted: true };
    }

    for (const chunk of chunks) {
      if (!chunk) continue;
      const res = yield* sendContent({ text: chunk });
      if ("failure" in res) return res;
    }
    return { posted: true };
  });

  const post = Effect.fn("OpenBot.messagingPost")(function* (
    connectionId: string,
    placeId: string,
    markdown: string,
    attachments: ReadonlyArray<OpenBotMessagingAttachment> = [],
  ): Effect.fn.Return<{ posted: true } | { failure: MessagingPostFailure }> {
    const conn = connections.find((c) => c.id === connectionId);
    if (!conn) return { failure: "gone" };
    if (!conn.enabled) return { failure: "not-running" };
    const target = placeId || conn.defaultChatId || "";
    if (!target) return { failure: "refused" };

    switch (conn.platform) {
      case "telegram": {
        if (attachments.length > 0) {
          return yield* sendTelegramWithAttachments(conn, target, markdown, attachments);
        }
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
        if (attachments.length > 0) {
          return yield* sendDiscordWithAttachments(conn, target, markdown, attachments);
        }
        return yield* sendDiscord(connectionId, {
          action: "post",
          channelId: target,
          text: markdown,
        });
      case "slack":
        if (attachments.length > 0) {
          return yield* sendSlackWithAttachments(conn, target, markdown, attachments);
        }
        return yield* sendSlack(connectionId, {
          action: "post",
          channelId: target,
          text: markdown,
        });
      case "whatsapp": {
        if (conn.readOnly) return { failure: "refused" };
        if ((conn.whatsappMode ?? "cloud") === "personal") {
          return yield* sendPersonalWhatsApp(conn, target, markdown, attachments);
        }
        if (!conn.phoneNumberId) return { failure: "refused" };
        if (attachments.length > 0) {
          return yield* sendWhatsAppWithAttachments(conn, target, markdown, attachments);
        }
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

  const handleSlackEvent = Effect.fn("OpenBot.messagingSlackEvent")(function* (
    conn: StoredConnection,
    event: Record<string, unknown> | undefined,
  ) {
    if (!event) return;
    if (event.type !== "app_mention" && event.type !== "message") return;
    if (event.bot_id || event.subtype === "bot_message") return;

    const text = typeof event.text === "string" ? event.text : "";
    const rawFiles = Array.isArray(event.files) ? event.files : [];
    const attachments: OpenBotMessagingAttachment[] = [];
    const inboundFiles: MentionInboundFile[] = [];

    for (const rawFile of rawFiles) {
      if (!isRecord(rawFile)) continue;
      const name = String(rawFile.name ?? rawFile.title ?? "file");
      const mimeType = String(rawFile.mimetype ?? "application/octet-stream");
      const url =
        typeof rawFile.url_private === "string"
          ? rawFile.url_private
          : typeof rawFile.permalink === "string"
            ? rawFile.permalink
            : typeof rawFile.url_private_download === "string"
              ? rawFile.url_private_download
              : undefined;
      const sizeBytes = typeof rawFile.size === "number" ? rawFile.size : undefined;
      attachments.push({
        name,
        mimeType,
        ...(url ? { url } : {}),
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      });
      inboundFiles.push({
        id: String(rawFile.id ?? name),
        name,
        mimeType,
        size: sizeBytes ?? 0,
        url: url ?? "",
      });
    }

    if (!text.trim() && attachments.length === 0) return;

    const channelId = String(event.channel ?? "");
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
          files: inboundFiles,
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
          text: formatInboundTextWithAttachments(text, attachments),
          botId: conn.botId,
          channelId: conn.channelId,
          ...(attachments.length > 0 ? { attachments } : {}),
        })
        .pipe(Effect.ignore);
    }
  });

  const resolveTelegramFileUrl = Effect.fn("OpenBot.messagingTelegramGetFile")(function* (
    token: string,
    fileId: string,
  ): Effect.fn.Return<string | undefined> {
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(
          `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
        ),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!response?.ok) return undefined;
    const body = (yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null))) as {
      ok?: boolean;
      result?: { file_path?: string };
    } | null;
    const filePathResult = body?.ok ? body.result?.file_path : undefined;
    return filePathResult
      ? `https://api.telegram.org/file/bot${token}/${filePathResult}`
      : undefined;
  });

  const handleTelegramMessage = Effect.fn("OpenBot.messagingTelegramMessage")(function* (
    conn: StoredConnection,
    message: Record<string, unknown> | undefined,
  ) {
    if (!message) return;
    const text =
      typeof message.text === "string"
        ? message.text
        : typeof message.caption === "string"
          ? message.caption
          : "";
    const attachments: OpenBotMessagingAttachment[] = [];

    if (Array.isArray(message.photo) && message.photo.length > 0) {
      const largest = message.photo[message.photo.length - 1];
      if (isRecord(largest) && typeof largest.file_id === "string") {
        const url = yield* resolveTelegramFileUrl(conn.token, largest.file_id);
        const sizeBytes = typeof largest.file_size === "number" ? largest.file_size : undefined;
        attachments.push({
          name: `photo-${largest.file_unique_id ?? largest.file_id}.jpg`,
          mimeType: "image/jpeg",
          ...(url ? { url } : {}),
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        });
      }
    }

    if (isRecord(message.document) && typeof message.document.file_id === "string") {
      const doc = message.document;
      const url = yield* resolveTelegramFileUrl(conn.token, doc.file_id as string);
      const sizeBytes = typeof doc.file_size === "number" ? doc.file_size : undefined;
      attachments.push({
        name: String(doc.file_name ?? `document-${doc.file_id}`),
        mimeType: String(doc.mime_type ?? "application/octet-stream"),
        ...(url ? { url } : {}),
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      });
    }

    if (!text.trim() && attachments.length === 0) return;

    const chat = isRecord(message.chat) ? message.chat : undefined;
    const from = isRecord(message.from) ? message.from : undefined;
    const chatId = String(chat?.id ?? "");
    const senderName = String(from?.username ?? from?.first_name ?? "telegram-user");
    const formattedText = formatInboundTextWithAttachments(text, attachments);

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
          text: formattedText,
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
          text: formattedText,
          botId: conn.botId,
          channelId: conn.channelId,
          ...(attachments.length > 0 ? { attachments } : {}),
        })
        .pipe(Effect.ignore);
    }
  });

  const runDiscordGateway = Effect.fn("OpenBot.messagingDiscordGateway")(
    function* (connectionId: string, token: string) {
      let sessionId: string | null = null;
      let resumeGatewayUrl: string | null = null;
      let lastSequence: number | null = null;
      let botUserId: string | null = null;
      let attempt = 0;

      while (true) {
        const latestBefore = connections.find((c) => c.id === connectionId);
        if (!latestBefore || !latestBefore.enabled || latestBefore.gatewayEnabled === false) {
          setDiscordStatus(connectionId, "disconnected");
          return;
        }

        const targetUrl =
          sessionId && resumeGatewayUrl
            ? normalizeDiscordGatewayUrl(resumeGatewayUrl)
            : discordGatewayUrl;
        setDiscordStatus(connectionId, attempt === 0 ? "connecting" : "reconnecting");

        const outcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const { ws, events } = yield* openManagedSocket(targetUrl, createWebSocket);
            let heartbeatAcked = true;
            let heartbeatFiber: Fiber.Fiber<void> | null = null;
            let closeCode: number | null = null;

            while (true) {
              const event = yield* Queue.take(events).pipe(Effect.option);
              if (event._tag === "None") break;
              const current = event.value;

              if (current._tag === "close") {
                closeCode = current.code;
                break;
              }
              if (current._tag === "error" || current._tag === "open") {
                continue;
              }

              const payload = yield* Effect.try({
                try: () => parseJsonUnknown(current.data),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null));
              if (!isRecord(payload) || typeof payload.op !== "number") continue;

              if (typeof payload.s === "number") {
                lastSequence = payload.s;
              }

              switch (payload.op) {
                case 10: {
                  const data = isRecord(payload.d) ? payload.d : {};
                  const rawInterval =
                    typeof data.heartbeat_interval === "number" ? data.heartbeat_interval : 41_250;
                  const heartbeatIntervalMs = Math.max(25, rawInterval);
                  heartbeatAcked = true;

                  if (heartbeatFiber) {
                    yield* Fiber.interrupt(heartbeatFiber);
                    heartbeatFiber = null;
                  }
                  heartbeatFiber = yield* Effect.forever(
                    Effect.gen(function* () {
                      yield* Effect.sleep(Duration.millis(heartbeatIntervalMs));
                      if (!heartbeatAcked) {
                        closeSocketSafely(ws, 4000, "heartbeat timeout");
                        return yield* Effect.interrupt;
                      }
                      heartbeatAcked = false;
                      sendSocketJson(ws, { op: 1, d: lastSequence });
                    }),
                  ).pipe(Effect.forkScoped);

                  if (sessionId && lastSequence !== null) {
                    sendSocketJson(ws, {
                      op: 6,
                      d: {
                        token,
                        session_id: sessionId,
                        seq: lastSequence,
                      },
                    });
                  } else {
                    sendSocketJson(ws, {
                      op: 2,
                      d: {
                        token,
                        intents: DISCORD_GATEWAY_INTENTS,
                        properties: {
                          os: "linux",
                          browser: "t3code",
                          device: "t3code",
                        },
                      },
                    });
                  }
                  break;
                }
                case 1: {
                  sendSocketJson(ws, { op: 1, d: lastSequence });
                  break;
                }
                case 11: {
                  heartbeatAcked = true;
                  break;
                }
                case 7: {
                  setDiscordStatus(connectionId, "reconnecting");
                  closeSocketSafely(ws, 4000, "reconnect");
                  return { fatal: false };
                }
                case 9: {
                  if (payload.d !== true) {
                    sessionId = null;
                    resumeGatewayUrl = null;
                    lastSequence = null;
                  }
                  setDiscordStatus(connectionId, "reconnecting");
                  closeSocketSafely(ws, 4000, "invalid session");
                  return { fatal: false };
                }
                case 0: {
                  const eventName = typeof payload.t === "string" ? payload.t : "";
                  const data = isRecord(payload.d) ? payload.d : null;
                  if (eventName === "READY" && data) {
                    sessionId = typeof data.session_id === "string" ? data.session_id : sessionId;
                    resumeGatewayUrl =
                      typeof data.resume_gateway_url === "string"
                        ? data.resume_gateway_url
                        : resumeGatewayUrl;
                    if (isRecord(data.user) && typeof data.user.id === "string") {
                      botUserId = data.user.id;
                    }
                    attempt = 0;
                    setDiscordStatus(connectionId, "connected");
                  } else if (eventName === "RESUMED") {
                    attempt = 0;
                    setDiscordStatus(connectionId, "connected");
                  } else if (eventName === "MESSAGE_CREATE" && data) {
                    const author = isRecord(data.author) ? data.author : null;
                    const authorId = author && typeof author.id === "string" ? author.id : "";
                    if (author?.bot === true || (botUserId && authorId === botUserId)) {
                      break;
                    }

                    const content = typeof data.content === "string" ? data.content : "";
                    const rawAttachments = Array.isArray(data.attachments) ? data.attachments : [];
                    const attachments: OpenBotMessagingAttachment[] = [];
                    const inboundFiles: MentionInboundFile[] = [];

                    for (const rawAtt of rawAttachments) {
                      if (!isRecord(rawAtt)) continue;
                      const name = String(rawAtt.filename ?? "attachment");
                      const mimeType = String(rawAtt.content_type ?? "application/octet-stream");
                      const url = typeof rawAtt.url === "string" ? rawAtt.url : undefined;
                      const sizeBytes = typeof rawAtt.size === "number" ? rawAtt.size : undefined;
                      attachments.push({
                        name,
                        mimeType,
                        ...(url ? { url } : {}),
                        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
                      });
                      inboundFiles.push({
                        id: String(rawAtt.id ?? name),
                        name,
                        mimeType,
                        size: sizeBytes ?? 0,
                        url: url ?? "",
                      });
                    }

                    if (!content.trim() && attachments.length === 0) break;

                    const latest = connections.find((c) => c.id === connectionId);
                    if (!latest || !latest.enabled) break;

                    const isDm = !data.guild_id;
                    const mentions = Array.isArray(data.mentions) ? data.mentions : [];
                    const mentioned =
                      Boolean(botUserId) &&
                      (content.includes(`<@${botUserId}>`) ||
                        content.includes(`<@!${botUserId}>`) ||
                        mentions.some((m) => isRecord(m) && String(m.id ?? "") === botUserId));
                    const senderName = String(
                      author?.global_name ?? author?.username ?? "discord-user",
                    );
                    const member = isRecord(data.member) ? data.member : null;
                    const roleIds = Array.isArray(member?.roles)
                      ? member.roles.filter((r): r is string => typeof r === "string")
                      : [];
                    const discordChannelId = String(data.channel_id ?? "");

                    if ((mentioned || isDm) && hooks.onDiscordMention) {
                      yield* hooks
                        .onDiscordMention({
                          connectionId: latest.id,
                          serverName: String(data.guild_id ?? latest.accountLabel ?? latest.name),
                          channelId: discordChannelId,
                          channelName: discordChannelId,
                          messageId: String(data.id ?? ""),
                          authorId,
                          authorName: senderName,
                          authorRoleIds: roleIds,
                          text: content,
                          files: inboundFiles,
                          receivedAt: DateTime.formatIso(yield* DateTime.now),
                        })
                        .pipe(Effect.ignore);
                    }
                    if (hooks.onInboundMessage) {
                      yield* hooks
                        .onInboundMessage({
                          connectionId: latest.id,
                          platform: "discord",
                          chatId: discordChannelId,
                          senderName,
                          text: formatInboundTextWithAttachments(content, attachments),
                          botId: latest.botId,
                          channelId: latest.channelId,
                          ...(attachments.length > 0 ? { attachments } : {}),
                        })
                        .pipe(Effect.ignore);
                    }
                  }
                  break;
                }
              }
            }

            return {
              fatal: closeCode !== null && DISCORD_FATAL_CLOSE_CODES.has(closeCode),
            };
          }),
        );

        if (outcome.fatal) {
          setDiscordStatus(connectionId, "error");
          return;
        }
        setDiscordStatus(connectionId, "reconnecting");
        const delay = reconnectDelayMs(attempt);
        attempt += 1;
        yield* Effect.sleep(Duration.millis(delay));
      }
    },
    (effect, connectionId) =>
      effect.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            setDiscordStatus(connectionId, "disconnected");
          }),
        ),
        Effect.catchCause(() =>
          Effect.sync(() => {
            setDiscordStatus(connectionId, "error");
          }),
        ),
      ),
  );

  const runSlackSocketMode = Effect.fn("OpenBot.messagingSlackSocketMode")(
    function* (connectionId: string, appToken: string) {
      let attempt = 0;

      while (true) {
        const latestBefore = connections.find((c) => c.id === connectionId);
        if (!latestBefore || !latestBefore.enabled || !latestBefore.appToken) {
          setSlackStatus(connectionId, latestBefore?.appToken ? "disconnected" : "idle");
          return;
        }

        setSlackStatus(connectionId, attempt === 0 ? "connecting" : "reconnecting");
        const openResp = yield* Effect.tryPromise({
          try: () =>
            httpFetch(`${slackApiBaseUrl}/apps.connections.open`, {
              method: "POST",
              headers: { Authorization: `Bearer ${appToken}` },
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));

        const openJson = openResp?.ok
          ? ((yield* Effect.tryPromise({
              try: () => openResp.json(),
              catch: () => null,
            }).pipe(Effect.orElseSucceed(() => null))) as {
              ok?: boolean;
              url?: string;
              error?: string;
            } | null)
          : null;

        if (!openJson?.ok || !openJson.url) {
          if (openJson?.error && SLACK_FATAL_AUTH_ERRORS.has(openJson.error)) {
            setSlackStatus(connectionId, "error");
            return;
          }
          setSlackStatus(connectionId, "reconnecting");
          const delay = reconnectDelayMs(attempt);
          attempt += 1;
          yield* Effect.sleep(Duration.millis(delay));
          continue;
        }

        const wsUrl = openJson.url;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { ws, events } = yield* openManagedSocket(wsUrl, createWebSocket);

            while (true) {
              const event = yield* Queue.take(events).pipe(Effect.option);
              if (event._tag === "None") break;
              const current = event.value;

              if (current._tag === "close") break;
              if (current._tag === "error" || current._tag === "open") continue;

              const frame = yield* Effect.try({
                try: () => parseJsonUnknown(current.data),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null));
              if (!isRecord(frame)) continue;

              if (typeof frame.envelope_id === "string" && frame.envelope_id.length > 0) {
                sendSocketJson(ws, { envelope_id: frame.envelope_id });
              }

              if (frame.type === "hello") {
                attempt = 0;
                setSlackStatus(connectionId, "connected");
              } else if (frame.type === "disconnect") {
                setSlackStatus(connectionId, "reconnecting");
                closeSocketSafely(ws, 1000, "slack disconnect");
                break;
              } else if (frame.type === "events_api" && isRecord(frame.payload)) {
                const latest = connections.find((c) => c.id === connectionId);
                if (!latest || !latest.enabled) continue;
                const innerEvent = isRecord(frame.payload.event) ? frame.payload.event : undefined;
                yield* handleSlackEvent(latest, innerEvent);
              }
            }
          }),
        );

        setSlackStatus(connectionId, "reconnecting");
        const delay = reconnectDelayMs(attempt);
        attempt += 1;
        yield* Effect.sleep(Duration.millis(delay));
      }
    },
    (effect, connectionId) =>
      effect.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            const latest = connections.find((c) => c.id === connectionId);
            setSlackStatus(connectionId, latest?.appToken ? "disconnected" : "idle");
          }),
        ),
        Effect.catchCause(() =>
          Effect.sync(() => {
            setSlackStatus(connectionId, "error");
          }),
        ),
      ),
  );

  const getOrCreateWhatsAppKey = Effect.fn("OpenBot.messagingWhatsAppKey")(function* (
    connectionId: string,
  ) {
    const secretName = `openbot-whatsapp-key-${connectionId}`;
    const existing = yield* secrets
      .get(secretName)
      .pipe(Effect.mapError(() => refused("Could not read WhatsApp encryption key.")));
    if (Option.isSome(existing) && existing.value.byteLength === 32) {
      return existing.value;
    }
    const fresh = newStoreKey();
    yield* secrets
      .set(secretName, fresh)
      .pipe(Effect.mapError(() => refused("Could not persist WhatsApp encryption key.")));
    return fresh;
  });

  const stopPersonalWhatsApp = Effect.fn("OpenBot.messagingWhatsAppStop")(function* (
    connectionId: string,
    removeStore: boolean,
  ) {
    const state = personalWhatsApp.get(connectionId);
    if (state) {
      for (const unsubscribe of state.unsubscribe.splice(0)) unsubscribe();
      const handle = state.handle;
      state.handle = null;
      state.qr = null;
      state.pairingCode = null;
      state.status = "disconnected";
      if (handle) {
        yield* handle.session.stop().pipe(Effect.ignore);
      }
      if (removeStore) {
        personalWhatsApp.delete(connectionId);
      }
    }
    for (const pending of inFlightVersionFetches) {
      yield* Effect.promise(() => pending).pipe(Effect.ignore);
    }
    if (removeStore) {
      whatsappRuntime.delete(connectionId);
      whatsappRuntime.deleteFiles(connectionId);
      yield* secrets.remove(`openbot-whatsapp-key-${connectionId}`).pipe(Effect.ignore);
    } else {
      whatsappRuntime.close(connectionId);
    }
  });

  const startPersonalWhatsApp = Effect.fn("OpenBot.messagingWhatsAppStart")(function* (
    conn: StoredConnection,
    options: { readonly phoneNumber?: string; readonly pairing?: boolean } = {},
  ) {
    yield* stopPersonalWhatsApp(conn.id, false);
    const storeKey = yield* getOrCreateWhatsAppKey(conn.id);
    const wantsPairing = options.pairing ?? true;
    const handle = yield* Effect.try({
      try: () => whatsappRuntime.open(conn.id, storeKey, wantsPairing),
      catch: (cause) =>
        refused(
          cause instanceof Error
            ? `Could not open WhatsApp session: ${cause.message}`
            : "Could not open WhatsApp session.",
        ),
    });

    const linkedIdentity = whatsAppIdentity(handle);
    if (handle.store.linked) {
      whatsappRuntime.promote(conn.id);
    }

    const state: PersonalWhatsAppState = {
      status: "connecting",
      qr: null,
      pairingCode: null,
      phoneNumber: linkedIdentity?.number ?? conn.whatsappPhoneNumber ?? null,
      handle,
      unsubscribe: [],
      seen: new Set(),
    };
    personalWhatsApp.set(conn.id, state);

    const requestedPhone = options.phoneNumber?.replace(/[^0-9]/gu, "") ?? "";
    let pairingCodeRequested = false;

    state.unsubscribe.push(
      handle.session.onQr((qr) => {
        if (personalWhatsApp.get(conn.id) !== state) return;
        state.qr = qr;
        if (requestedPhone && !pairingCodeRequested) {
          pairingCodeRequested = true;
          Queue.offerUnsafe(whatsappEvents, {
            _tag: "requestPairingCode",
            connectionId: conn.id,
            phoneNumber: requestedPhone,
          });
        }
        hooks.changed();
      }),
      handle.session.onState((sessionState) => {
        if (personalWhatsApp.get(conn.id) !== state) return;
        state.status = mapWhatsAppSessionState(sessionState);
        if (sessionState === "open") {
          state.qr = null;
          state.pairingCode = null;
          if (handle.store.linked) {
            whatsappRuntime.promote(conn.id);
          }
          const identity = whatsAppIdentity(handle);
          if (identity) {
            state.phoneNumber = identity.number;
            const displayName = handle.store.creds.me?.name?.trim();
            const label = displayName
              ? `${displayName} (${maskedNumber(identity.number)})`
              : maskedNumber(identity.number);
            Queue.offerUnsafe(whatsappEvents, {
              _tag: "linked",
              connectionId: conn.id,
              phoneNumber: identity.number,
              accountLabel: label,
            });
          }
        }
        hooks.changed();
      }),
      handle.session.onUpsert(({ messages, type }) => {
        if (personalWhatsApp.get(conn.id) !== state) return;
        Queue.offerUnsafe(whatsappEvents, {
          _tag: "upsert",
          connectionId: conn.id,
          messages,
          type,
        });
      }),
    );

    handle.session.start({ codeLink: Boolean(requestedPhone) });
    hooks.changed();
  });

  const handlePersonalWhatsAppMessage = Effect.fn("OpenBot.messagingWhatsAppPersonalInbound")(
    function* (conn: StoredConnection, state: PersonalWhatsAppState, msg: WAMessage, type: string) {
      const handle = state.handle;
      if (!handle) return;
      const rawRemoteJid = msg.key.remoteJid;
      if (!rawRemoteJid) return;

      const dedupKey = whatsAppDedupKey(msg);
      if (!dedupKey) return;
      const isFresh = freshUpsert(type, msg, handle.session.upsertWindow());
      if (!isFresh && type !== "append") return;
      if (state.seen.has(dedupKey)) return;
      state.seen.add(dedupKey);
      if (state.seen.size > WHATSAPP_SEEN_LIMIT) {
        const oldest = state.seen.values().next().value;
        if (oldest !== undefined) state.seen.delete(oldest);
      }

      const rawChatJid = jidNormalizedUser(rawRemoteJid);
      const isGroup = Boolean(isJidGroup(rawChatJid));
      const contactNumber = isGroup ? null : (rawChatJid.split("@")[0]?.split(":")[0] ?? null);
      const rules = buildWhatsAppRules(conn, rawChatJid, contactNumber);
      const identity = whatsAppIdentity(handle) ?? {
        number:
          state.phoneNumber ??
          conn.whatsappPhoneNumber ??
          handle.session.socket()?.user?.id?.split("@")[0]?.split(":")[0] ??
          "whatsapp",
        lid: null,
      };
      const historyOnly = !isFresh || Boolean(conn.readOnly) || isReadOnlyChat(rules, rawChatJid);
      const nowMs = hooks.whatsappNow ? hooks.whatsappNow() : yield* Clock.currentTimeMillis;

      const event = yield* Effect.tryPromise({
        try: () =>
          whatsAppInbound(msg, {
            me: identity,
            openedAt: handle.session.openedAt,
            now: nowMs,
            rules,
            chats: handle.chats,
            isOwnPost: (id) => handle.session.isOwnPost(id),
            threadOf: (id) => handle.store.getPost(id)?.threadKey ?? null,
            numberForLid: async (lid) => {
              const mapping = handle.session.socket()?.signalRepository.lidMapping;
              const pn = mapping ? await mapping.getPNForLID(lid).catch(() => null) : null;
              return pn ? (jidNormalizedUser(pn).split("@")[0]?.split(":")[0] ?? null) : null;
            },
            historyOnly,
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));

      if (!event || event.type !== "message") return;
      if (
        event.isGroup &&
        event.message.requiresLink &&
        !answersEveryMessage(rules, event.chatJid)
      ) {
        return;
      }

      if (conn.statusReactions !== false && !conn.readOnly) {
        yield* handle.session
          .send(event.chatJid, { react: { text: "👀", key: msg.key } })
          .pipe(Effect.ignore);
      }
      if (conn.workingMessage !== false && !conn.readOnly) {
        yield* handle.session.send(event.chatJid, { text: "Working on it…" }).pipe(Effect.ignore);
      }

      const attachments: OpenBotMessagingAttachment[] = [];
      for (const file of event.message.files) {
        let dataBase64: string | undefined;
        const mediaMessage = handle.chats.media(file.url);
        if (mediaMessage && file.size <= WHATSAPP_MEDIA_MAX_BYTES) {
          const filesDir = whatsappRuntime.filesPath(conn.id);
          const safeName = file.name.replace(/[^a-zA-Z0-9._-]/gu, "_").slice(0, 120) || "media";
          const destination = path.join(filesDir, `${event.message.platformMessageId}-${safeName}`);
          yield* fs.makeDirectory(filesDir, { recursive: true }).pipe(Effect.ignore);
          const downloaded = yield* Effect.tryPromise({
            try: () =>
              downloadWhatsAppMedia(
                handle.session,
                mediaMessage,
                destination,
                WHATSAPP_MEDIA_MAX_BYTES,
              ),
            catch: () => null,
          }).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (downloaded) {
            const bytes = yield* fs.readFile(destination).pipe(Effect.orElseSucceed(() => null));
            if (bytes) {
              dataBase64 = Buffer.from(bytes).toString("base64");
            }
          }
        }
        attachments.push({
          name: file.name,
          mimeType: file.mimeType,
          ...(dataBase64 ? { dataBase64 } : {}),
          ...(file.size > 0 ? { sizeBytes: file.size } : {}),
        });
      }

      if (hooks.onInboundMessage) {
        const senderName =
          handle.chats.name(event.message.authorId) ??
          msg.pushName?.trim() ??
          event.message.authorId;
        yield* hooks
          .onInboundMessage({
            connectionId: conn.id,
            platform: "whatsapp",
            chatId: event.chatJid,
            senderName,
            text: formatInboundTextWithAttachments(event.message.text, attachments),
            botId: conn.botId,
            channelId: conn.channelId,
            ...(attachments.length > 0 ? { attachments } : {}),
          })
          .pipe(Effect.ignore);
      }

      if (conn.statusReactions !== false && !conn.readOnly) {
        yield* handle.session
          .send(event.chatJid, { react: { text: "✅", key: msg.key } })
          .pipe(Effect.ignore);
      }
    },
  );

  yield* Effect.forever(
    Effect.gen(function* () {
      const event = yield* Queue.take(whatsappEvents);
      switch (event._tag) {
        case "requestPairingCode": {
          const state = personalWhatsApp.get(event.connectionId);
          const handle = state?.handle;
          if (!state || !handle) break;
          const code = yield* handle.session
            .requestPairingCode(event.phoneNumber)
            .pipe(Effect.orElseSucceed(() => null));
          if (personalWhatsApp.get(event.connectionId) !== state) break;
          if (code) {
            state.pairingCode = code.replace(/[^A-Z0-9]/giu, "").toUpperCase();
          } else {
            state.status = "error";
          }
          hooks.changed();
          break;
        }
        case "linked": {
          yield* lock.withPermit(
            Effect.gen(function* () {
              const existing = connections.find((c) => c.id === event.connectionId);
              if (!existing) return;
              if (
                existing.whatsappPhoneNumber === event.phoneNumber &&
                existing.accountLabel === event.accountLabel
              ) {
                return;
              }
              const nowIso = DateTime.formatIso(yield* DateTime.now);
              const next = connections.map((c) =>
                c.id === event.connectionId
                  ? {
                      ...c,
                      whatsappPhoneNumber: event.phoneNumber,
                      accountLabel: event.accountLabel,
                      updatedAt: nowIso,
                    }
                  : c,
              );
              yield* persist(next).pipe(Effect.ignore);
            }),
          );
          hooks.changed();
          break;
        }
        case "upsert": {
          const conn = connections.find(
            (c) =>
              c.id === event.connectionId &&
              c.platform === "whatsapp" &&
              (c.whatsappMode ?? "cloud") === "personal",
          );
          const state = personalWhatsApp.get(event.connectionId);
          if (!conn || !conn.enabled || !state?.handle) break;
          for (const msg of event.messages) {
            yield* handlePersonalWhatsAppMessage(conn, state, msg, event.type);
          }
          break;
        }
      }
    }),
  ).pipe(Effect.forkIn(scope));

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closing = true;
      for (const id of personalWhatsApp.keys()) {
        yield* stopPersonalWhatsApp(id, false);
      }
      whatsappRuntime.closeAll();
    }),
  );

  const stopListener = Effect.fn("OpenBot.messagingStopListener")(function* (connectionId: string) {
    activeSignatures.delete(connectionId);
    const fiber = liveFibers.get(connectionId);
    if (fiber) {
      liveFibers.delete(connectionId);
      yield* Fiber.interrupt(fiber);
    }
    discordGatewayStatuses.delete(connectionId);
    slackSocketStatuses.delete(connectionId);
    yield* stopPersonalWhatsApp(connectionId, true);
  });

  const desiredSignature = (conn: StoredConnection): string | null => {
    if (!conn.enabled) return null;
    if (conn.platform === "discord" && conn.gatewayEnabled !== false && conn.token) {
      return `discord:${conn.token}`;
    }
    if (conn.platform === "slack" && conn.appToken) {
      return `slack:${conn.appToken}`;
    }
    return null;
  };

  const reconcileListener = Effect.fn("OpenBot.messagingReconcileListener")(function* (
    conn: StoredConnection,
  ) {
    const nextSig = desiredSignature(conn);
    const prevSig = activeSignatures.get(conn.id) ?? null;
    if (nextSig === prevSig) {
      if (!nextSig) {
        if (conn.platform === "discord") {
          setDiscordStatus(conn.id, "disconnected");
        } else if (conn.platform === "slack") {
          setSlackStatus(conn.id, conn.appToken ? "disconnected" : "idle");
        }
      }
      return;
    }

    const prevFiber = liveFibers.get(conn.id);
    if (prevFiber) {
      liveFibers.delete(conn.id);
      activeSignatures.delete(conn.id);
      yield* Fiber.interrupt(prevFiber);
    }

    if (!nextSig) {
      if (conn.platform === "discord") {
        setDiscordStatus(conn.id, "disconnected");
      } else if (conn.platform === "slack") {
        setSlackStatus(conn.id, conn.appToken ? "disconnected" : "idle");
      }
      return;
    }

    activeSignatures.set(conn.id, nextSig);
    if (conn.platform === "discord") {
      setDiscordStatus(conn.id, "connecting");
      const fiber = yield* runDiscordGateway(conn.id, conn.token).pipe(Effect.forkIn(scope));
      liveFibers.set(conn.id, fiber);
    } else if (conn.platform === "slack" && conn.appToken) {
      setSlackStatus(conn.id, "connecting");
      const fiber = yield* runSlackSocketMode(conn.id, conn.appToken).pipe(Effect.forkIn(scope));
      liveFibers.set(conn.id, fiber);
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
    const event = isRecord(payload.event) ? payload.event : undefined;
    yield* handleSlackEvent(conn, event);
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
    const message = isRecord(payload?.message) ? payload.message : undefined;
    yield* handleTelegramMessage(conn, message);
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

  const resolveWhatsAppMediaUrl = Effect.fn("OpenBot.messagingWhatsAppGetMedia")(function* (
    token: string,
    mediaId: string,
  ): Effect.fn.Return<string | undefined> {
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!response?.ok) return undefined;
    const body = (yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null))) as { url?: string } | null;
    return typeof body?.url === "string" ? body.url : undefined;
  });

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
                messages?: Array<{
                  from?: string;
                  text?: { body?: string };
                  image?: { id?: string; mime_type?: string; caption?: string; url?: string };
                  document?: {
                    id?: string;
                    filename?: string;
                    mime_type?: string;
                    caption?: string;
                    url?: string;
                  };
                }>;
              };
            }>;
          }>;
        },
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    for (const entry of payload?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const msg of change.value?.messages ?? []) {
          if (!msg.from || !hooks.onInboundMessage) continue;
          const attachments: OpenBotMessagingAttachment[] = [];
          if (msg.image) {
            const url =
              msg.image.url ??
              (msg.image.id ? yield* resolveWhatsAppMediaUrl(conn.token, msg.image.id) : undefined);
            attachments.push({
              name: `image-${msg.image.id ?? "media"}.jpg`,
              mimeType: msg.image.mime_type ?? "image/jpeg",
              ...(url ? { url } : {}),
            });
          }
          if (msg.document) {
            const url =
              msg.document.url ??
              (msg.document.id
                ? yield* resolveWhatsAppMediaUrl(conn.token, msg.document.id)
                : undefined);
            attachments.push({
              name: msg.document.filename ?? `document-${msg.document.id ?? "media"}`,
              mimeType: msg.document.mime_type ?? "application/octet-stream",
              ...(url ? { url } : {}),
            });
          }
          const text = msg.text?.body ?? msg.image?.caption ?? msg.document?.caption ?? "";
          if (!text.trim() && attachments.length === 0) continue;
          yield* hooks
            .onInboundMessage({
              connectionId: conn.id,
              platform: "whatsapp",
              chatId: msg.from,
              senderName: msg.from,
              text: formatInboundTextWithAttachments(text, attachments),
              botId: conn.botId,
              channelId: conn.channelId,
              ...(attachments.length > 0 ? { attachments } : {}),
            })
            .pipe(Effect.ignore);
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
            const whatsappMode: OpenBotWhatsAppMode = input.whatsappMode ?? "cloud";
            const isPersonalWhatsApp = input.platform === "whatsapp" && whatsappMode === "personal";
            const token = (input.token ?? "").trim();
            if (!isPersonalWhatsApp && !token) {
              return yield* refused("Bot / access token is required.");
            }
            const phoneNumberId = input.phoneNumberId?.trim() || null;
            const appToken = input.appToken?.trim() || null;
            const accountLabel = isPersonalWhatsApp
              ? null
              : yield* verifyCredentials({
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
              ...(input.platform === "slack" ? { appToken } : {}),
              ...(input.platform === "discord"
                ? { gatewayEnabled: input.gatewayEnabled ?? true }
                : {}),
              ...(input.platform === "whatsapp"
                ? {
                    whatsappMode,
                    whatsappPhoneNumber: null,
                    everyMessage: input.everyMessage ?? false,
                    readOnly: input.readOnly ?? false,
                    statusReactions: input.statusReactions ?? true,
                    workingMessage: input.workingMessage ?? true,
                  }
                : {}),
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
            yield* reconcileListener(entry);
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
            const nextToken = input.token !== undefined ? input.token.trim() : existing.token;
            const nextPhoneNumberId =
              input.phoneNumberId !== undefined
                ? input.phoneNumberId?.trim() || null
                : existing.phoneNumberId;
            const prevWhatsAppMode: OpenBotWhatsAppMode = existing.whatsappMode ?? "cloud";
            const nextWhatsAppMode: OpenBotWhatsAppMode =
              existing.platform === "whatsapp"
                ? (input.whatsappMode ?? prevWhatsAppMode)
                : prevWhatsAppMode;
            let nextAccountLabel = existing.accountLabel;
            const needsCloudVerify =
              existing.platform !== "whatsapp" || nextWhatsAppMode === "cloud";
            if (
              needsCloudVerify &&
              (input.token !== undefined ||
                input.phoneNumberId !== undefined ||
                (existing.platform === "whatsapp" &&
                  prevWhatsAppMode === "personal" &&
                  nextWhatsAppMode === "cloud"))
            ) {
              if (!nextToken) {
                return yield* refused("Bot / access token is required.");
              }
              nextAccountLabel = yield* verifyCredentials({
                platform: existing.platform,
                token: nextToken,
                phoneNumberId: nextPhoneNumberId,
              });
            }
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            const updated: StoredConnection = {
              ...existing,
              name: input.name !== undefined ? input.name.trim() : existing.name,
              enabled: input.enabled ?? existing.enabled,
              token: nextToken,
              accountLabel: nextAccountLabel,
              ...(existing.platform === "slack"
                ? {
                    appToken:
                      input.appToken !== undefined
                        ? input.appToken?.trim() || null
                        : (existing.appToken ?? null),
                  }
                : {}),
              ...(existing.platform === "discord"
                ? {
                    gatewayEnabled:
                      input.gatewayEnabled !== undefined
                        ? input.gatewayEnabled
                        : (existing.gatewayEnabled ?? true),
                  }
                : {}),
              ...(existing.platform === "whatsapp"
                ? {
                    whatsappMode: nextWhatsAppMode,
                    everyMessage:
                      input.everyMessage !== undefined
                        ? input.everyMessage
                        : (existing.everyMessage ?? false),
                    readOnly:
                      input.readOnly !== undefined ? input.readOnly : (existing.readOnly ?? false),
                    statusReactions:
                      input.statusReactions !== undefined
                        ? input.statusReactions
                        : (existing.statusReactions ?? true),
                    workingMessage:
                      input.workingMessage !== undefined
                        ? input.workingMessage
                        : (existing.workingMessage ?? true),
                  }
                : {}),
              signingSecret:
                input.signingSecret !== undefined
                  ? input.signingSecret?.trim() || null
                  : existing.signingSecret,
              phoneNumberId: nextPhoneNumberId,
              verifyToken:
                input.verifyToken !== undefined
                  ? input.verifyToken?.trim() || null
                  : existing.verifyToken,
              botId: input.botId !== undefined ? input.botId : existing.botId,
              channelId: input.channelId !== undefined ? input.channelId : existing.channelId,
              defaultChatId:
                input.defaultChatId !== undefined
                  ? input.defaultChatId?.trim() || null
                  : existing.defaultChatId,
              updatedAt: nowIso,
            };
            const next = connections.map((c) => (c.id === input.id ? updated : c));
            yield* persist(next).pipe(
              Effect.mapError(() => refused("Could not update messaging connection.")),
            );
            if (
              existing.platform === "whatsapp" &&
              (nextWhatsAppMode !== "personal" || !updated.enabled)
            ) {
              yield* stopPersonalWhatsApp(updated.id, false);
            } else if (
              existing.platform === "whatsapp" &&
              nextWhatsAppMode === "personal" &&
              !existing.enabled &&
              updated.enabled &&
              updated.whatsappPhoneNumber &&
              (yield* fs
                .exists(whatsappRuntime.storePath(updated.id))
                .pipe(Effect.orElseSucceed(() => false)))
            ) {
              yield* startPersonalWhatsApp(updated, { pairing: false }).pipe(Effect.ignore);
            }
            yield* reconcileListener(updated);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "disconnect": {
            yield* stopListener(input.id);
            const next = connections.filter((c) => c.id !== input.id);
            yield* persist(next).pipe(
              Effect.mapError(() => refused("Could not remove messaging connection.")),
            );
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "whatsappStartPairing": {
            const conn = connections.find(
              (c) => c.id === input.connectionId && c.platform === "whatsapp",
            );
            if (!conn) {
              return yield* new OpenBotChannelError({
                reason: "not-found",
                message: "WhatsApp connection not found.",
              });
            }
            if ((conn.whatsappMode ?? "cloud") !== "personal") {
              return yield* refused(
                "WhatsApp pairing is only available for Personal mode connections.",
              );
            }
            yield* startPersonalWhatsApp(conn, {
              ...(input.phoneNumber?.trim() ? { phoneNumber: input.phoneNumber.trim() } : {}),
              pairing: true,
            });
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "whatsappStopPairing": {
            const conn = connections.find(
              (c) => c.id === input.connectionId && c.platform === "whatsapp",
            );
            if (!conn) {
              return yield* new OpenBotChannelError({
                reason: "not-found",
                message: "WhatsApp connection not found.",
              });
            }
            yield* stopPersonalWhatsApp(conn.id, false);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "send": {
            const attachments = input.attachments ?? [];
            if (!input.text.trim() && attachments.length === 0) {
              return yield* refused("Message text or at least one attachment is required.");
            }
            const sent = yield* post(input.connectionId, input.placeId, input.text, attachments);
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
        yield* handleTelegramMessage(conn, update.message);
      }
    }
  });

  for (const conn of connections) {
    yield* reconcileListener(conn);
    if (
      conn.platform === "whatsapp" &&
      conn.whatsappMode === "personal" &&
      conn.enabled &&
      conn.whatsappPhoneNumber &&
      (yield* fs.exists(whatsappRuntime.storePath(conn.id)))
    ) {
      yield* startPersonalWhatsApp(conn, { pairing: false }).pipe(Effect.ignore);
    }
  }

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
