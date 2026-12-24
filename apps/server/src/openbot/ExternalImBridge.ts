import type {
  OpenBotMessagingStatusKey,
  OpenBotMessagingStatusTexts,
} from "@t3tools/contracts/openbotIntegrations";
import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  AGENT_QUEUE_LIMIT,
  AUTHOR_QUEUE_LIMIT,
  CANCEL_TEXT,
  type ExternalConversationRoute,
  type ExternalInteractiveAction,
  type ExternalInteractiveMessageBody,
  type ExternalMessageButton,
  isQuietAnswer,
  PROMPT_REPLY_CHARACTERS,
  QUIET_ANSWER,
} from "./BotMessaging.ts";

export { AGENT_QUEUE_LIMIT, AUTHOR_QUEUE_LIMIT, CANCEL_TEXT, isQuietAnswer, QUIET_ANSWER };

const STATUS_EDIT_MIN_INTERVAL_MS = 1_500;
const STATUS_PREVIEW_MAX_CHARS = 320;
const APPROVAL_PROMPT_MAX_CHARS = 1_500;
const APPROVAL_ACCEPT_TEXT = /^(?:approve|approved|yes|y|allow|accept|ok|confirm)[.!]*$/iu;
const APPROVAL_DECLINE_TEXT = /^(?:deny|denied|no|n|decline|reject|refuse)[.!]*$/iu;
export const FINAL_POST_ATTEMPTS = 5;
const DEFAULT_FINAL_RETRY_DELAY_MS = 250;
const EMPTY_MESSAGE_TEXT = "(The message has no text.)";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

export interface ExternalFailureDelivery {
  readonly destination: "self" | "chat" | "quiet";
  readonly targetChatId: string | null;
  readonly text: string | null;
  readonly reactFailed: boolean;
}

export interface ExternalImMessagingPort {
  readonly postStatusMessage: (
    target: string,
    body: ExternalInteractiveMessageBody,
  ) => Effect.Effect<{ readonly ok: boolean; readonly messageId: string | null }>;
  readonly editStatusMessage: (
    target: string,
    messageId: string,
    body: ExternalInteractiveMessageBody,
  ) => Effect.Effect<{ readonly ok: boolean; readonly messageId: string | null }>;
  readonly deleteStatusMessage: (
    target: string,
    messageId: string,
  ) => Effect.Effect<{ readonly ok: boolean }>;
  readonly postPrivateReply: (
    target: string,
    userId: string,
    text: string,
    replyHandle?: string,
  ) => Effect.Effect<{ readonly ok: boolean }>;
  readonly sendStatusUpdate: (
    target: string,
    status: { readonly type: "working" | "completed" | "failed" | "stopped" },
  ) => Effect.Effect<{ readonly ok: boolean }>;
  readonly forwardReplyToExternal?: (
    targetKey: string,
    text: string,
    options?: {
      readonly agentId?: string;
      readonly replaceMessageId?: string | null;
      readonly maxRetries?: number;
    },
  ) => Effect.Effect<{ readonly posted: boolean }>;
  readonly getInboundRoute?: (targetKey: string) => ExternalConversationRoute | null;
  readonly postsStatusForTarget?: (target: string) => boolean;
  readonly postsNoticesForTarget?: (target: string) => boolean;
  readonly statusTextForTarget?: (
    target: string,
    key: OpenBotMessagingStatusKey,
    fallback?: string,
  ) => string;
  readonly resolveStatusTextsForTarget?: (target: string) => {
    readonly texts: OpenBotMessagingStatusTexts;
    readonly defaults: OpenBotMessagingStatusTexts;
  } | null;
  readonly resolveFailureDelivery?: (
    target: string,
    reason?: string | null,
    atMs?: number,
  ) => ExternalFailureDelivery;
  readonly deliverWhatsAppFailureNotice?: (
    target: string,
    reason?: string | null,
    atMs?: number,
  ) => Effect.Effect<{
    readonly ok: boolean;
    readonly destination: "self" | "chat" | "quiet";
    readonly text: string | null;
  }>;
  readonly everyMessageGroup?: (connectionId: string, chatId: string) => boolean;
}

export interface ExternalImBridgeOptions {
  readonly database?: OpenBotDatabase;
  readonly maxFinalAttempts?: number;
  readonly finalRetryDelayMs?: number;
}

export interface ExternalRunEntry {
  readonly bindingKey: string;
  readonly connectionId: string | null;
  readonly agentId: string;
  readonly agentName: string;
  readonly deliveryId: string;
  threadId: string | null;
  turnId: string | null;
  readonly requesterId: string | null;
  readonly stopToken: string;
  statusMessageId: string | null;
  lastEditedAt: number;
  lastText: string;
  stopped: boolean;
  messaging: ExternalImMessagingPort;
  onStop: () => Effect.Effect<void>;
}

export interface ExternalApprovalRegistration {
  readonly kind: "askUi" | "vault" | "email" | "tool";
  readonly requestId: string;
  readonly agentId: string;
  readonly threadId?: string | null;
  readonly title: string;
  readonly message: string;
  readonly approveLabel?: string;
  readonly declineLabel?: string;
  readonly danger?: boolean;
  readonly resolve: (decision: "accept" | "decline") => Effect.Effect<void>;
}

export interface PersistedPendingFinal {
  readonly answer: boolean;
  readonly text: string;
  readonly outcome: "completed" | "failed" | "stopped";
  readonly agentId?: string | null;
  readonly reason?: string | null;
}

interface StoredStatusPost {
  readonly bindingKey: string;
  readonly connectionId: string;
  readonly messageId: string | null;
  readonly stopToken: string | null;
  readonly final?: PersistedPendingFinal;
  readonly mergedMessageIds?: ReadonlyArray<string>;
  readonly restored?: boolean;
}

interface PendingExternalApproval {
  readonly acceptToken: string;
  readonly declineToken: string;
  readonly kind: ExternalApprovalRegistration["kind"];
  readonly requestId: string;
  readonly bindingKey: string;
  readonly connectionId: string;
  readonly requesterId: string | null;
  readonly promptMessageId: string | null;
  readonly promptText: string;
  readonly messaging: ExternalImMessagingPort;
  readonly resolve: (decision: "accept" | "decline") => Effect.Effect<void>;
  resolved: boolean;
}

export interface ExternalQueueEntry {
  readonly entryId: string;
  readonly bindingKey: string;
  readonly connectionId: string;
  readonly agentId: string;
  readonly chatId: string;
  readonly threadKey: string | null;
  readonly authorId: string;
  readonly authorName: string;
  text: string;
  status: "queued" | "running";
  deliveryId: string | null;
  readonly platformMessageId: string;
  readonly mergedMessageIds: string[];
}

export interface ExternalQueueAdmissionInput {
  readonly bindingKey: string;
  readonly connectionId: string;
  readonly agentId: string;
  readonly chatId: string;
  readonly threadKey?: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly platformMessageId: string;
  readonly text: string;
  readonly replyTo?: { readonly authorName: string; readonly text: string } | null;
  readonly messaging?: ExternalImMessagingPort;
  readonly notifyBusy?: boolean;
}

export type ExternalQueueAdmissionResult =
  | {
      readonly status: "queued";
      readonly entryId: string;
      readonly waiting: boolean;
    }
  | {
      readonly status: "merged";
      readonly entryId: string;
      readonly deliveryId: string | null;
      readonly mergedText: string;
      readonly mergedMessageIds: ReadonlyArray<string>;
    }
  | {
      readonly status: "busy";
      readonly noticeText: string | null;
      readonly destination: "self" | "chat" | "quiet";
    };

const truncate = (value: string, max: number): string => {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
};

const stopButtons = (token: string): ReadonlyArray<ExternalMessageButton> => [
  { action: "stop", label: "Stop", token, style: "danger" },
];

const connectionIdFromKey = (bindingKey: string, port: ExternalImMessagingPort): string => {
  const route = port.getInboundRoute?.(bindingKey);
  if (route?.connectionId) return route.connectionId;
  const idx = bindingKey.indexOf(":");
  if (idx > 0) return bindingKey.slice(0, idx);
  return bindingKey;
};

const initBridgeTables = (db: OpenBotDatabase["connection"]) => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS t3_openbot_im_status_posts (
      binding_key TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      message_id TEXT,
      stop_token TEXT,
      final_json TEXT,
      merged_ids_json TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS t3_openbot_im_stop_tokens (
      token TEXT PRIMARY KEY,
      binding_key TEXT NOT NULL,
      requester_id TEXT,
      connection_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS t3_openbot_im_approvals (
      request_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      request_id TEXT NOT NULL,
      binding_key TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      requester_id TEXT,
      prompt_message_id TEXT,
      prompt_text TEXT NOT NULL,
      accept_token TEXT NOT NULL,
      decline_token TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS t3_openbot_im_received_reactions (
      reaction_key TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
};

const parseJsonSafe = (raw: string): unknown => {
  try {
    return decodeJson(raw);
  } catch {
    return undefined;
  }
};

export const makeExternalImBridge = Effect.fn("OpenBot.makeExternalImBridge")(function* (
  messaging: ExternalImMessagingPort,
  options: ExternalImBridgeOptions = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const db = options.database?.connection ?? null;
  const maxFinalAttempts = Math.max(1, options.maxFinalAttempts ?? FINAL_POST_ATTEMPTS);
  const finalRetryDelayMs = Math.max(0, options.finalRetryDelayMs ?? DEFAULT_FINAL_RETRY_DELAY_MS);

  const runsByKey = new Map<string, ExternalRunEntry>();
  const runsByStopToken = new Map<string, ExternalRunEntry>();
  const runsByThreadId = new Map<string, ExternalRunEntry>();
  const runsByAgentId = new Map<string, Set<ExternalRunEntry>>();
  const approvalsByToken = new Map<string, PendingExternalApproval>();
  const approvalsByRequestKey = new Map<string, PendingExternalApproval>();
  const storedPosts = new Map<string, StoredStatusPost>();
  const receivedReactions = new Map<string, string>();
  const queueEntries = new Map<string, ExternalQueueEntry>();
  const queueEntryIdByDeliveryId = new Map<string, string>();

  if (db) {
    initBridgeTables(db);
    const postRows = db
      .prepare(
        `SELECT binding_key, connection_id, message_id, stop_token, final_json, merged_ids_json
         FROM t3_openbot_im_status_posts`,
      )
      .all() as Array<Record<string, unknown>>;
    for (const row of postRows) {
      const bindingKey = String(row.binding_key);
      let parsedFinal: PersistedPendingFinal | undefined;
      if (typeof row.final_json === "string" && row.final_json.trim()) {
        const decoded = parseJsonSafe(row.final_json);
        if (decoded && typeof decoded === "object") {
          parsedFinal = decoded as PersistedPendingFinal;
        }
      }
      let mergedIds: ReadonlyArray<string> | undefined;
      if (typeof row.merged_ids_json === "string" && row.merged_ids_json.trim()) {
        const decoded = parseJsonSafe(row.merged_ids_json);
        if (Array.isArray(decoded)) {
          mergedIds = decoded.filter((v): v is string => typeof v === "string");
        }
      }
      storedPosts.set(bindingKey, {
        bindingKey,
        connectionId: String(row.connection_id),
        messageId: typeof row.message_id === "string" ? row.message_id : null,
        stopToken: typeof row.stop_token === "string" ? row.stop_token : null,
        ...(parsedFinal ? { final: parsedFinal } : {}),
        ...(mergedIds && mergedIds.length > 0 ? { mergedMessageIds: mergedIds } : {}),
        restored: true,
      });
    }
    const reactionRows = db
      .prepare("SELECT reaction_key, connection_id FROM t3_openbot_im_received_reactions")
      .all() as Array<Record<string, unknown>>;
    for (const row of reactionRows) {
      receivedReactions.set(String(row.reaction_key), String(row.connection_id));
    }
  }

  const persistStatusPost = (post: StoredStatusPost) => {
    storedPosts.set(post.bindingKey, post);
    if (!db) return;
    db.prepare(
      `INSERT OR REPLACE INTO t3_openbot_im_status_posts
         (binding_key, connection_id, message_id, stop_token, final_json, merged_ids_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      post.bindingKey,
      post.connectionId,
      post.messageId,
      post.stopToken,
      post.final ? encodeJson(post.final) : null,
      post.mergedMessageIds && post.mergedMessageIds.length > 0
        ? encodeJson(post.mergedMessageIds)
        : null,
      DateTime.formatIso(DateTime.nowUnsafe()),
    );
  };

  const deletePersistedStatusPost = (bindingKey: string, stopToken?: string | null) => {
    storedPosts.delete(bindingKey);
    if (!db) return;
    db.prepare("DELETE FROM t3_openbot_im_status_posts WHERE binding_key = ?").run(bindingKey);
    if (stopToken) {
      db.prepare("DELETE FROM t3_openbot_im_stop_tokens WHERE token = ?").run(stopToken);
    } else {
      db.prepare("DELETE FROM t3_openbot_im_stop_tokens WHERE binding_key = ?").run(bindingKey);
    }
  };

  const persistStopToken = (
    token: string,
    bindingKey: string,
    requesterId: string | null,
    connectionId: string,
  ) => {
    if (!db) return;
    db.prepare(
      `INSERT OR REPLACE INTO t3_openbot_im_stop_tokens
         (token, binding_key, requester_id, connection_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(token, bindingKey, requesterId, connectionId, DateTime.formatIso(DateTime.nowUnsafe()));
  };

  const persistApproval = (key: string, record: PendingExternalApproval) => {
    if (!db) return;
    db.prepare(
      `INSERT OR REPLACE INTO t3_openbot_im_approvals
         (request_key, kind, request_id, binding_key, connection_id, requester_id, prompt_message_id, prompt_text, accept_token, decline_token, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      key,
      record.kind,
      record.requestId,
      record.bindingKey,
      record.connectionId,
      record.requesterId,
      record.promptMessageId,
      record.promptText,
      record.acceptToken,
      record.declineToken,
      DateTime.formatIso(DateTime.nowUnsafe()),
    );
  };

  const deletePersistedApproval = (key: string) => {
    if (!db) return;
    db.prepare("DELETE FROM t3_openbot_im_approvals WHERE request_key = ?").run(key);
  };

  const recordReceivedReaction = (reactionKey: string, connectionId: string) => {
    receivedReactions.set(reactionKey, connectionId);
    if (!db) return;
    db.prepare(
      `INSERT OR REPLACE INTO t3_openbot_im_received_reactions (reaction_key, connection_id, created_at)
       VALUES (?, ?, ?)`,
    ).run(reactionKey, connectionId, DateTime.formatIso(DateTime.nowUnsafe()));
  };

  const clearReceivedReaction = (reactionKey: string) => {
    receivedReactions.delete(reactionKey);
    if (!db) return;
    db.prepare("DELETE FROM t3_openbot_im_received_reactions WHERE reaction_key = ?").run(
      reactionKey,
    );
  };

  const clearConnectionReactions = (connectionId: string) => {
    for (const [key, connId] of receivedReactions.entries()) {
      if (connId === connectionId) receivedReactions.delete(key);
    }
    if (!db) return;
    db.prepare("DELETE FROM t3_openbot_im_received_reactions WHERE connection_id = ?").run(
      connectionId,
    );
  };

  const requestKey = (kind: ExternalApprovalRegistration["kind"], requestId: string) =>
    `${kind}:${requestId}`;

  const findActiveRun = (agentId: string, threadId?: string | null): ExternalRunEntry | null => {
    if (threadId) {
      const byThread = runsByThreadId.get(threadId);
      if (byThread && !byThread.stopped) return byThread;
    }
    const byAgent = runsByAgentId.get(agentId);
    if (!byAgent || byAgent.size === 0) return null;
    let latest: ExternalRunEntry | null = null;
    for (const entry of byAgent) {
      if (!entry.stopped) latest = entry;
    }
    return latest;
  };

  const resolveStatusTexts = (bindingKey: string, port: ExternalImMessagingPort = messaging) =>
    port.resolveStatusTextsForTarget?.(bindingKey) ?? null;

  const statusTextFor = (
    bindingKey: string,
    key: OpenBotMessagingStatusKey,
    fallback?: string,
    port: ExternalImMessagingPort = messaging,
  ): string => {
    if (port.statusTextForTarget) {
      return port.statusTextForTarget(bindingKey, key, fallback);
    }
    if (fallback !== undefined) return fallback;
    switch (key) {
      case "working":
        return "Working on it…";
      case "queued":
        return "Queued, I'll get to this shortly.";
      case "busy":
        return "Busy right now. Please try again in a moment.";
      case "delegated":
        return "Handed off to a teammate.";
      case "stopped":
        return "Stopped.";
      case "failed":
        return "Something went wrong. Please try again.";
      case "noAnswer":
        return "No answer right now.";
    }
  };

  const postsStatus = (bindingKey: string, port: ExternalImMessagingPort = messaging): boolean =>
    port.postsStatusForTarget ? port.postsStatusForTarget(bindingKey) : true;

  const postsNotices = (bindingKey: string, port: ExternalImMessagingPort = messaging): boolean =>
    port.postsNoticesForTarget ? port.postsNoticesForTarget(bindingKey) : true;

  const resolveFailureDelivery = (
    bindingKey: string,
    reason?: string | null,
    atMs?: number,
    port: ExternalImMessagingPort = messaging,
  ): ExternalFailureDelivery => {
    if (port.resolveFailureDelivery) {
      return port.resolveFailureDelivery(bindingKey, reason, atMs);
    }
    if (!postsNotices(bindingKey, port)) {
      return { destination: "quiet", targetChatId: null, text: null, reactFailed: true };
    }
    return {
      destination: "chat",
      targetChatId: null,
      text: statusTextFor(bindingKey, reason === "busy" ? "busy" : "failed", undefined, port),
      reactFailed: true,
    };
  };

  const startRun = Effect.fn("ExternalImBridge.startRun")(function* (input: {
    readonly bindingKey: string;
    readonly connectionId?: string | null;
    readonly agentId: string;
    readonly agentName: string;
    readonly deliveryId: string;
    readonly threadId?: string | null;
    readonly turnId?: string | null;
    readonly requesterId?: string | null;
    readonly messaging?: ExternalImMessagingPort;
    readonly onStop: () => Effect.Effect<void>;
  }) {
    const activeMessaging = input.messaging ?? messaging;
    const existing = runsByKey.get(input.bindingKey);
    if (existing) {
      if (input.threadId) {
        existing.threadId = input.threadId;
        runsByThreadId.set(input.threadId, existing);
      }
      if (input.turnId) existing.turnId = input.turnId;
      existing.messaging = activeMessaging;
      existing.onStop = input.onStop;
      return existing;
    }
    const connectionId =
      input.connectionId ?? connectionIdFromKey(input.bindingKey, activeMessaging);
    const stopToken = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
    const initialText = activeMessaging.statusTextForTarget
      ? activeMessaging.statusTextForTarget(
          input.bindingKey,
          "working",
          `${input.agentName} is working…`,
        )
      : `${input.agentName} is working…`;
    yield* activeMessaging
      .sendStatusUpdate(input.bindingKey, { type: "working" })
      .pipe(Effect.ignore);
    const shouldPostStatus = postsStatus(input.bindingKey, activeMessaging);
    const posted = shouldPostStatus
      ? yield* activeMessaging
          .postStatusMessage(input.bindingKey, {
            text: initialText,
            buttons: stopButtons(stopToken),
            kind: "working",
          })
          .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })))
      : { ok: false, messageId: null };
    const now = yield* Clock.currentTimeMillis;
    const entry: ExternalRunEntry = {
      bindingKey: input.bindingKey,
      connectionId,
      agentId: input.agentId,
      agentName: input.agentName,
      deliveryId: input.deliveryId,
      threadId: input.threadId ?? null,
      turnId: input.turnId ?? null,
      requesterId: input.requesterId ?? null,
      stopToken,
      statusMessageId: posted.ok ? posted.messageId : null,
      lastEditedAt: now,
      lastText: initialText,
      stopped: false,
      messaging: activeMessaging,
      onStop: input.onStop,
    };
    runsByKey.set(input.bindingKey, entry);
    runsByStopToken.set(stopToken, entry);
    if (entry.threadId) runsByThreadId.set(entry.threadId, entry);
    const set = runsByAgentId.get(entry.agentId) ?? new Set<ExternalRunEntry>();
    set.add(entry);
    runsByAgentId.set(entry.agentId, set);
    persistStopToken(stopToken, input.bindingKey, entry.requesterId, connectionId);
    persistStatusPost({
      bindingKey: input.bindingKey,
      connectionId,
      messageId: entry.statusMessageId,
      stopToken,
    });
    return entry;
  });

  const attachThread = (
    bindingKey: string,
    threadId: string,
    turnId: string,
    onStop?: () => Effect.Effect<void>,
  ) => {
    const entry = runsByKey.get(bindingKey);
    if (!entry) return;
    if (entry.threadId && entry.threadId !== threadId) {
      runsByThreadId.delete(entry.threadId);
    }
    entry.threadId = threadId;
    entry.turnId = turnId;
    if (onStop) entry.onStop = onStop;
    runsByThreadId.set(threadId, entry);
  };

  const updateProgress = Effect.fn("ExternalImBridge.updateProgress")(function* (
    threadIdOrKey: string,
    narrative: string,
  ) {
    const entry = runsByThreadId.get(threadIdOrKey) ?? runsByKey.get(threadIdOrKey);
    if (!entry || entry.stopped || !entry.statusMessageId) return;
    const trimmed = narrative.trim();
    if (trimmed.length === 0) return;
    const workingHeader = statusTextFor(
      entry.bindingKey,
      "working",
      `${entry.agentName} is working…`,
      entry.messaging,
    );
    const nextText = `${workingHeader}\n${truncate(trimmed, STATUS_PREVIEW_MAX_CHARS)}`;
    if (nextText === entry.lastText) return;
    const now = yield* Clock.currentTimeMillis;
    if (now - entry.lastEditedAt < STATUS_EDIT_MIN_INTERVAL_MS) return;
    entry.lastEditedAt = now;
    entry.lastText = nextText;
    yield* entry.messaging
      .editStatusMessage(entry.bindingKey, entry.statusMessageId, {
        text: nextText,
        buttons: stopButtons(entry.stopToken),
      })
      .pipe(Effect.ignore);
  });

  const cleanupRun = (entry: ExternalRunEntry) => {
    runsByKey.delete(entry.bindingKey);
    runsByStopToken.delete(entry.stopToken);
    if (entry.threadId) runsByThreadId.delete(entry.threadId);
    const set = runsByAgentId.get(entry.agentId);
    if (set) {
      set.delete(entry);
      if (set.size === 0) runsByAgentId.delete(entry.agentId);
    }
    const queueEntryId = queueEntryIdByDeliveryId.get(entry.deliveryId);
    if (queueEntryId) {
      queueEntryIdByDeliveryId.delete(entry.deliveryId);
      queueEntries.delete(queueEntryId);
    }
  };

  const finishRun = Effect.fn("ExternalImBridge.finishRun")(function* (
    bindingKey: string,
    outcome: "completed" | "failed" | "stopped",
    options: {
      readonly clearStatusMessage?: boolean;
      readonly summaryText?: string;
      readonly reason?: string | null;
      readonly messaging?: ExternalImMessagingPort;
    } = {},
  ): Effect.fn.Return<{ readonly replacedStatusMessageId: string | null }> {
    const entry = runsByKey.get(bindingKey);
    const stored = storedPosts.get(bindingKey);
    const activeMessaging = options.messaging ?? entry?.messaging ?? messaging;
    if (!entry) {
      deletePersistedStatusPost(bindingKey, stored?.stopToken);
      if (
        stored?.messageId &&
        (options.clearStatusMessage || outcome === "completed" || outcome === "stopped")
      ) {
        yield* activeMessaging
          .deleteStatusMessage(bindingKey, stored.messageId)
          .pipe(Effect.ignore);
      }
      if (outcome === "failed") {
        const failurePlan = resolveFailureDelivery(
          bindingKey,
          options.reason ?? null,
          undefined,
          activeMessaging,
        );
        if (failurePlan.destination === "self" && activeMessaging.deliverWhatsAppFailureNotice) {
          yield* activeMessaging
            .deliverWhatsAppFailureNotice(bindingKey, options.reason ?? null)
            .pipe(Effect.ignore);
        }
        if (stored?.messageId) {
          if (failurePlan.destination === "self" || failurePlan.destination === "quiet") {
            yield* activeMessaging
              .deleteStatusMessage(bindingKey, stored.messageId)
              .pipe(Effect.ignore);
          } else {
            const failureText =
              options.summaryText ??
              failurePlan.text ??
              statusTextFor(bindingKey, "failed", "Run failed.", activeMessaging);
            yield* activeMessaging
              .editStatusMessage(bindingKey, stored.messageId, {
                text: failureText,
                buttons: [],
              })
              .pipe(Effect.ignore);
          }
        }
        if (failurePlan.reactFailed) {
          yield* activeMessaging
            .sendStatusUpdate(bindingKey, { type: outcome })
            .pipe(Effect.ignore);
        }
      } else {
        yield* activeMessaging.sendStatusUpdate(bindingKey, { type: outcome }).pipe(Effect.ignore);
      }
      return { replacedStatusMessageId: stored?.messageId ?? null };
    }
    cleanupRun(entry);
    deletePersistedStatusPost(bindingKey, entry.stopToken);
    const statusMessageId = entry.statusMessageId;
    let reactFailed = true;

    if (outcome === "failed") {
      const failurePlan = resolveFailureDelivery(
        entry.bindingKey,
        options.reason ?? null,
        undefined,
        activeMessaging,
      );
      reactFailed = failurePlan.reactFailed;
      if (failurePlan.destination === "self") {
        if (activeMessaging.deliverWhatsAppFailureNotice) {
          yield* activeMessaging
            .deliverWhatsAppFailureNotice(entry.bindingKey, options.reason ?? null)
            .pipe(Effect.ignore);
        }
        if (statusMessageId) {
          yield* activeMessaging
            .deleteStatusMessage(entry.bindingKey, statusMessageId)
            .pipe(Effect.ignore);
        }
      } else if (failurePlan.destination === "quiet") {
        if (statusMessageId) {
          yield* activeMessaging
            .deleteStatusMessage(entry.bindingKey, statusMessageId)
            .pipe(Effect.ignore);
        }
      } else {
        const failureText =
          options.summaryText ??
          failurePlan.text ??
          statusTextFor(entry.bindingKey, "failed", "Run failed.", activeMessaging);
        if (statusMessageId) {
          if (options.clearStatusMessage) {
            yield* activeMessaging
              .deleteStatusMessage(entry.bindingKey, statusMessageId)
              .pipe(Effect.ignore);
          } else {
            yield* activeMessaging
              .editStatusMessage(entry.bindingKey, statusMessageId, {
                text: failureText,
                buttons: [],
              })
              .pipe(Effect.ignore);
          }
        }
      }
    } else if (statusMessageId) {
      if (options.clearStatusMessage) {
        yield* activeMessaging
          .deleteStatusMessage(entry.bindingKey, statusMessageId)
          .pipe(Effect.ignore);
      } else {
        const text =
          options.summaryText ??
          (outcome === "stopped"
            ? statusTextFor(
                entry.bindingKey,
                "stopped",
                `${entry.agentName} stopped.`,
                activeMessaging,
              )
            : undefined);
        if (text && postsNotices(entry.bindingKey, activeMessaging)) {
          yield* activeMessaging
            .editStatusMessage(entry.bindingKey, statusMessageId, {
              text,
              buttons: [],
            })
            .pipe(Effect.ignore);
        } else {
          yield* activeMessaging
            .deleteStatusMessage(entry.bindingKey, statusMessageId)
            .pipe(Effect.ignore);
        }
      }
    }

    if (outcome !== "failed" || reactFailed) {
      yield* activeMessaging
        .sendStatusUpdate(entry.bindingKey, { type: outcome })
        .pipe(Effect.ignore);
    }
    return { replacedStatusMessageId: statusMessageId };
  });

  const deliverFinalWithRetry = Effect.fn("ExternalImBridge.deliverFinalWithRetry")(
    function* (input: {
      readonly bindingKey: string;
      readonly connectionId?: string | null;
      readonly agentId?: string | null;
      readonly outcome: "completed" | "failed" | "stopped";
      readonly text?: string | null;
      readonly reason?: string | null;
      readonly replaceMessageId?: string | null;
      readonly messaging?: ExternalImMessagingPort;
    }): Effect.fn.Return<{
      readonly delivered: boolean;
      readonly attempts: number;
      readonly quiet?: boolean;
    }> {
      const activeMessaging =
        input.messaging ?? runsByKey.get(input.bindingKey)?.messaging ?? messaging;
      const connectionId =
        input.connectionId ??
        runsByKey.get(input.bindingKey)?.connectionId ??
        storedPosts.get(input.bindingKey)?.connectionId ??
        connectionIdFromKey(input.bindingKey, activeMessaging);
      const existingStatusId =
        input.replaceMessageId !== undefined
          ? input.replaceMessageId
          : (runsByKey.get(input.bindingKey)?.statusMessageId ??
            storedPosts.get(input.bindingKey)?.messageId ??
            null);
      const existingStopToken =
        runsByKey.get(input.bindingKey)?.stopToken ??
        storedPosts.get(input.bindingKey)?.stopToken ??
        null;

      if (input.outcome === "completed" && input.text && isQuietAnswer(input.text)) {
        if (existingStatusId) {
          yield* activeMessaging
            .deleteStatusMessage(input.bindingKey, existingStatusId)
            .pipe(Effect.ignore);
        }
        const activeRun = runsByKey.get(input.bindingKey);
        if (activeRun) cleanupRun(activeRun);
        deletePersistedStatusPost(input.bindingKey, existingStopToken);
        return { delivered: true, attempts: 0, quiet: true };
      }

      const finalPayload: PersistedPendingFinal = {
        answer: input.outcome === "completed" && Boolean(input.text?.trim()),
        text: input.text ?? "",
        outcome: input.outcome,
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      };
      persistStatusPost({
        bindingKey: input.bindingKey,
        connectionId,
        messageId: existingStatusId,
        stopToken: existingStopToken,
        final: finalPayload,
      });

      let delivered = false;
      let attempts = 0;

      for (let attempt = 0; attempt < maxFinalAttempts; attempt += 1) {
        attempts = attempt + 1;
        // On the final attempt, drop placeholder replaceMessageId so a stale/deleted status post cannot block delivery.
        const placeholder = attempt + 1 >= maxFinalAttempts ? null : existingStatusId;

        if (finalPayload.answer) {
          if (activeMessaging.forwardReplyToExternal) {
            const res = yield* activeMessaging
              .forwardReplyToExternal(input.bindingKey, finalPayload.text, {
                ...(input.agentId ? { agentId: input.agentId } : {}),
                replaceMessageId: placeholder,
                maxRetries: 0,
              })
              .pipe(Effect.orElseSucceed(() => ({ posted: false })));
            delivered = res.posted;
          } else if (placeholder) {
            const edited = yield* activeMessaging
              .editStatusMessage(input.bindingKey, placeholder, {
                text: finalPayload.text,
                buttons: [],
              })
              .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
            delivered = edited.ok;
          } else {
            const posted = yield* activeMessaging
              .postStatusMessage(input.bindingKey, { text: finalPayload.text })
              .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
            delivered = posted.ok;
          }
        } else if (input.outcome === "failed") {
          const failurePlan = resolveFailureDelivery(
            input.bindingKey,
            input.reason ?? null,
            undefined,
            activeMessaging,
          );
          if (failurePlan.destination === "quiet") {
            if (placeholder) {
              yield* activeMessaging
                .deleteStatusMessage(input.bindingKey, placeholder)
                .pipe(Effect.ignore);
            }
            delivered = true;
          } else if (
            failurePlan.destination === "self" &&
            activeMessaging.deliverWhatsAppFailureNotice
          ) {
            const res = yield* activeMessaging
              .deliverWhatsAppFailureNotice(input.bindingKey, input.reason ?? null)
              .pipe(
                Effect.orElseSucceed(() => ({
                  ok: false,
                  destination: "self" as const,
                  text: null,
                })),
              );
            delivered = res.ok;
            if (delivered && placeholder) {
              yield* activeMessaging
                .deleteStatusMessage(input.bindingKey, placeholder)
                .pipe(Effect.ignore);
            }
          } else {
            const noticeText =
              failurePlan.text ??
              statusTextFor(input.bindingKey, "failed", "Something went wrong.", activeMessaging);
            if (placeholder) {
              const edited = yield* activeMessaging
                .editStatusMessage(input.bindingKey, placeholder, { text: noticeText, buttons: [] })
                .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
              delivered = edited.ok;
            } else {
              const posted = yield* activeMessaging
                .postStatusMessage(input.bindingKey, { text: noticeText })
                .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
              delivered = posted.ok;
            }
          }
        } else {
          const noticeText =
            input.outcome === "stopped"
              ? statusTextFor(input.bindingKey, "stopped", "Stopped.", activeMessaging)
              : statusTextFor(
                  input.bindingKey,
                  "noAnswer",
                  "No answer right now.",
                  activeMessaging,
                );
          if (!postsNotices(input.bindingKey, activeMessaging)) {
            if (placeholder) {
              yield* activeMessaging
                .deleteStatusMessage(input.bindingKey, placeholder)
                .pipe(Effect.ignore);
            }
            delivered = true;
          } else if (placeholder) {
            const edited = yield* activeMessaging
              .editStatusMessage(input.bindingKey, placeholder, { text: noticeText, buttons: [] })
              .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
            delivered = edited.ok;
          } else {
            const posted = yield* activeMessaging
              .postStatusMessage(input.bindingKey, { text: noticeText })
              .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
            delivered = posted.ok;
          }
        }

        if (delivered) break;
        if (attempt + 1 < maxFinalAttempts && finalRetryDelayMs > 0) {
          yield* Effect.sleep(Duration.millis(finalRetryDelayMs));
        }
      }

      const activeRun = runsByKey.get(input.bindingKey);
      if (activeRun) cleanupRun(activeRun);
      if (delivered) {
        deletePersistedStatusPost(input.bindingKey, existingStopToken);
        yield* activeMessaging
          .sendStatusUpdate(input.bindingKey, { type: input.outcome })
          .pipe(Effect.ignore);
      } else {
        deletePersistedStatusPost(input.bindingKey, existingStopToken);
      }
      return { delivered, attempts };
    },
  );

  const settleStatusPosts = Effect.fn("ExternalImBridge.settleStatusPosts")(function* (
    connectionId: string,
    messagingOverride?: ExternalImMessagingPort,
  ): Effect.fn.Return<{ readonly settled: number }> {
    const activeMessaging = messagingOverride ?? messaging;
    let settled = 0;
    for (const [bindingKey, stored] of Array.from(storedPosts.entries())) {
      if (stored.connectionId !== connectionId) continue;
      if (stored.final) {
        const res = yield* deliverFinalWithRetry({
          bindingKey,
          connectionId,
          agentId: stored.final.agentId ?? null,
          outcome: stored.final.outcome,
          text: stored.final.text,
          reason: stored.final.reason ?? null,
          replaceMessageId: stored.messageId,
          messaging: activeMessaging,
        });
        if (res.delivered) settled += 1;
        continue;
      }
      if (!stored.restored || runsByKey.has(bindingKey)) continue;
      const res = yield* deliverFinalWithRetry({
        bindingKey,
        connectionId,
        outcome: "stopped",
        replaceMessageId: stored.messageId,
        messaging: activeMessaging,
      });
      if (res.delivered) settled += 1;
    }
    return { settled };
  });

  const statusMessageIdFor = (bindingKey: string): string | null =>
    runsByKey.get(bindingKey)?.statusMessageId ?? storedPosts.get(bindingKey)?.messageId ?? null;

  const surfaceApproval = Effect.fn("ExternalImBridge.surfaceApproval")(function* (
    input: ExternalApprovalRegistration,
  ): Effect.fn.Return<{
    readonly posted: boolean;
    readonly token: string | null;
    readonly acceptToken: string | null;
    readonly declineToken: string | null;
  }> {
    const run = findActiveRun(input.agentId, input.threadId);
    if (!run) {
      return { posted: false, token: null, acceptToken: null, declineToken: null };
    }
    const key = requestKey(input.kind, input.requestId);
    const existing = approvalsByRequestKey.get(key);
    if (existing && !existing.resolved) {
      return {
        posted: true,
        token: existing.acceptToken,
        acceptToken: existing.acceptToken,
        declineToken: existing.declineToken,
      };
    }
    const acceptToken = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
    const declineToken = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
    const promptText = truncate(`**${input.title}**\n${input.message}`, APPROVAL_PROMPT_MAX_CHARS);
    const buttons: ReadonlyArray<ExternalMessageButton> = [
      {
        action: "accept",
        label: input.approveLabel ?? "Approve",
        token: acceptToken,
        style: input.danger ? "danger" : "primary",
      },
      {
        action: "decline",
        label: input.declineLabel ?? "Deny",
        token: declineToken,
        style: "danger",
      },
    ];
    const posted = yield* run.messaging
      .postStatusMessage(run.bindingKey, { text: promptText, buttons, kind: "approval" })
      .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
    if (!posted.ok) {
      return { posted: false, token: null, acceptToken: null, declineToken: null };
    }
    const record: PendingExternalApproval = {
      acceptToken,
      declineToken,
      kind: input.kind,
      requestId: input.requestId,
      bindingKey: run.bindingKey,
      connectionId: run.connectionId ?? connectionIdFromKey(run.bindingKey, run.messaging),
      requesterId: run.requesterId,
      promptMessageId: posted.messageId,
      promptText,
      messaging: run.messaging,
      resolve: input.resolve,
      resolved: false,
    };
    approvalsByToken.set(acceptToken, record);
    approvalsByToken.set(declineToken, record);
    approvalsByRequestKey.set(key, record);
    persistApproval(key, record);
    return { posted: true, token: acceptToken, acceptToken, declineToken };
  });

  const markApprovalResolvedExternally = Effect.fn(
    "ExternalImBridge.markApprovalResolvedExternally",
  )(function* (kind: ExternalApprovalRegistration["kind"], requestId: string, label: string) {
    const key = requestKey(kind, requestId);
    const record = approvalsByRequestKey.get(key);
    if (!record || record.resolved) return;
    record.resolved = true;
    approvalsByToken.delete(record.acceptToken);
    approvalsByToken.delete(record.declineToken);
    approvalsByRequestKey.delete(key);
    deletePersistedApproval(key);
    if (record.promptMessageId) {
      yield* record.messaging
        .editStatusMessage(record.bindingKey, record.promptMessageId, {
          text: `${record.promptText}\n\n${label}`,
          buttons: [],
        })
        .pipe(Effect.ignore);
    }
  });

  const handleInteractiveAction = Effect.fn("ExternalImBridge.handleInteractiveAction")(function* (
    action: ExternalInteractiveAction,
  ) {
    if (action.type === "stop") {
      const run = runsByStopToken.get(action.token);
      if (!run || run.stopped) {
        return;
      }
      if (run.requesterId && (!action.actorId || action.actorId !== run.requesterId)) {
        if (action.actorId || action.replyHandle) {
          yield* run.messaging
            .postPrivateReply(
              run.bindingKey,
              action.actorId,
              "Only the person who started this request can stop it.",
              action.replyHandle,
            )
            .pipe(Effect.ignore);
        }
        return;
      }
      run.stopped = true;
      yield* run.onStop().pipe(Effect.ignore);
      yield* finishRun(run.bindingKey, "stopped", {
        summaryText: statusTextFor(
          run.bindingKey,
          "stopped",
          `${run.agentName} stopped.`,
          run.messaging,
        ),
      });
      return;
    }

    const approval = approvalsByToken.get(action.token);
    const decisionMatchesToken =
      approval !== undefined &&
      ((action.decision === "accept" && action.token === approval.acceptToken) ||
        (action.decision === "decline" && action.token === approval.declineToken));
    if (!approval || approval.resolved || !decisionMatchesToken) {
      const target = action.threadTs
        ? `${action.connectionId}:${action.chatId}:${action.threadTs}`
        : `${action.connectionId}:${action.chatId}`;
      if (action.messageId) {
        yield* messaging
          .editStatusMessage(target, action.messageId, {
            text: "This approval request is no longer active.",
            buttons: [],
          })
          .pipe(Effect.ignore);
      }
      if (action.actorId || action.replyHandle) {
        yield* messaging
          .postPrivateReply(
            target,
            action.actorId,
            "This approval request is no longer active.",
            action.replyHandle,
          )
          .pipe(Effect.ignore);
      }
      return;
    }
    if (approval.requesterId && (!action.actorId || action.actorId !== approval.requesterId)) {
      if (action.actorId || action.replyHandle) {
        yield* approval.messaging
          .postPrivateReply(
            approval.bindingKey,
            action.actorId,
            "Only the person who sent the original request can approve or deny this.",
            action.replyHandle,
          )
          .pipe(Effect.ignore);
      }
      return;
    }
    approval.resolved = true;
    approvalsByToken.delete(approval.acceptToken);
    approvalsByToken.delete(approval.declineToken);
    const key = requestKey(approval.kind, approval.requestId);
    approvalsByRequestKey.delete(key);
    deletePersistedApproval(key);
    yield* approval.resolve(action.decision).pipe(Effect.ignore);
    if (approval.promptMessageId) {
      const suffix = action.decision === "accept" ? "✅ Approved" : "❌ Denied";
      yield* approval.messaging
        .editStatusMessage(approval.bindingKey, approval.promptMessageId, {
          text: `${approval.promptText}\n\n${suffix}`,
          buttons: [],
        })
        .pipe(Effect.ignore);
    }
  });

  const admitExternalMessage = Effect.fn("ExternalImBridge.admitExternalMessage")(function* (
    input: ExternalQueueAdmissionInput,
  ): Effect.fn.Return<ExternalQueueAdmissionResult> {
    const activeMessaging = input.messaging ?? messaging;
    const pendingForAgent: ExternalQueueEntry[] = [];
    for (const entry of queueEntries.values()) {
      if (entry.agentId === input.agentId) pendingForAgent.push(entry);
    }
    const byAuthor = pendingForAgent.filter((entry) => entry.authorId === input.authorId);

    if (pendingForAgent.length >= AGENT_QUEUE_LIMIT || byAuthor.length >= AUTHOR_QUEUE_LIMIT) {
      const mergeTarget = byAuthor.findLast(
        (entry) => entry.status === "queued" && entry.bindingKey === input.bindingKey,
      );
      if (mergeTarget) {
        const added = [
          input.replyTo
            ? `(In reply to ${input.replyTo.authorName}: ${input.replyTo.text.slice(0, PROMPT_REPLY_CHARACTERS)})`
            : "",
          input.text,
        ]
          .filter(Boolean)
          .join("\n");
        mergeTarget.text =
          [mergeTarget.text === EMPTY_MESSAGE_TEXT ? "" : mergeTarget.text, added]
            .filter(Boolean)
            .join("\n\n") || EMPTY_MESSAGE_TEXT;
        mergeTarget.mergedMessageIds.push(input.platformMessageId);
        const existingStored = storedPosts.get(mergeTarget.bindingKey);
        if (existingStored) {
          persistStatusPost({
            ...existingStored,
            mergedMessageIds: [...mergeTarget.mergedMessageIds],
          });
        }
        return {
          status: "merged",
          entryId: mergeTarget.entryId,
          deliveryId: mergeTarget.deliveryId,
          mergedText: mergeTarget.text,
          mergedMessageIds: [...mergeTarget.mergedMessageIds],
        };
      }

      const failurePlan = resolveFailureDelivery(
        input.bindingKey,
        "busy",
        undefined,
        activeMessaging,
      );
      const noticeText =
        failurePlan.text ??
        statusTextFor(
          input.bindingKey,
          "busy",
          "Busy right now. Please try again in a moment.",
          activeMessaging,
        );
      if (input.notifyBusy !== false) {
        if (failurePlan.destination === "self" && activeMessaging.deliverWhatsAppFailureNotice) {
          yield* activeMessaging
            .deliverWhatsAppFailureNotice(input.bindingKey, "busy")
            .pipe(Effect.ignore);
        } else if (failurePlan.destination === "chat" && noticeText) {
          yield* activeMessaging
            .postStatusMessage(input.bindingKey, { text: noticeText })
            .pipe(Effect.ignore);
        }
        if (failurePlan.reactFailed) {
          yield* activeMessaging
            .sendStatusUpdate(input.bindingKey, { type: "failed" })
            .pipe(Effect.ignore);
        }
      }
      return {
        status: "busy",
        noticeText: failurePlan.destination === "quiet" ? null : noticeText,
        destination: failurePlan.destination,
      };
    }

    const waiting = pendingForAgent.some((entry) => entry.status === "running");
    const entryId = `imq-${(yield* random.uuidV4()).slice(0, 12)}`;
    const entry: ExternalQueueEntry = {
      entryId,
      bindingKey: input.bindingKey,
      connectionId: input.connectionId,
      agentId: input.agentId,
      chatId: input.chatId,
      threadKey: input.threadKey ?? null,
      authorId: input.authorId,
      authorName: input.authorName,
      text: input.text || EMPTY_MESSAGE_TEXT,
      status: "queued",
      deliveryId: null,
      platformMessageId: input.platformMessageId,
      mergedMessageIds: [],
    };
    queueEntries.set(entryId, entry);
    return { status: "queued", entryId, waiting };
  });

  const bindQueuedDelivery = (entryId: string, deliveryId: string) => {
    const entry = queueEntries.get(entryId);
    if (!entry) return;
    if (entry.deliveryId) {
      queueEntryIdByDeliveryId.delete(entry.deliveryId);
    }
    entry.deliveryId = deliveryId;
    queueEntryIdByDeliveryId.set(deliveryId, entryId);
  };

  const markQueuedStarted = (entryId: string) => {
    const entry = queueEntries.get(entryId);
    if (entry) entry.status = "running";
  };

  const markQueuedFinished = (entryId: string) => {
    const entry = queueEntries.get(entryId);
    if (entry?.deliveryId) {
      queueEntryIdByDeliveryId.delete(entry.deliveryId);
    }
    queueEntries.delete(entryId);
  };

  const markQueuedDeliveryStarted = (deliveryId: string) => {
    const entryId = queueEntryIdByDeliveryId.get(deliveryId);
    if (entryId) markQueuedStarted(entryId);
  };

  const markQueuedDeliveryFinished = (deliveryId: string) => {
    const entryId = queueEntryIdByDeliveryId.get(deliveryId);
    if (entryId) markQueuedFinished(entryId);
    else queueEntryIdByDeliveryId.delete(deliveryId);
  };

  const getQueuedEntry = (entryId: string): ExternalQueueEntry | null =>
    queueEntries.get(entryId) ?? null;

  const getQueuedEntryForDelivery = (deliveryId: string): ExternalQueueEntry | null => {
    const entryId = queueEntryIdByDeliveryId.get(deliveryId);
    return entryId ? (queueEntries.get(entryId) ?? null) : null;
  };

  const interceptApprovalReply = Effect.fn("ExternalImBridge.interceptApprovalReply")(
    function* (input: {
      readonly connectionId: string;
      readonly chatId: string;
      readonly bindingKey?: string | null;
      readonly authorId: string;
      readonly text: string;
      readonly attachmentsCount?: number;
      readonly messaging?: ExternalImMessagingPort;
    }): Effect.fn.Return<{
      readonly handled: boolean;
      readonly decision?: "accept" | "decline" | null;
    }> {
      if ((input.attachmentsCount ?? 0) > 0) return { handled: false };
      const trimmed = input.text.trim();
      const decision: "accept" | "decline" | null = APPROVAL_ACCEPT_TEXT.test(trimmed)
        ? "accept"
        : APPROVAL_DECLINE_TEXT.test(trimmed)
          ? "decline"
          : null;
      if (decision === null) return { handled: false };

      let matched: PendingExternalApproval | null = null;
      for (const candidate of approvalsByRequestKey.values()) {
        if (candidate.resolved) continue;
        if (input.bindingKey && candidate.bindingKey === input.bindingKey) {
          matched = candidate;
          break;
        }
        if (candidate.connectionId === input.connectionId) {
          const route = candidate.messaging.getInboundRoute?.(candidate.bindingKey);
          if (!route || route.chatId === input.chatId) {
            matched = candidate;
          }
        }
      }
      if (!matched) return { handled: false };

      if (matched.requesterId && matched.requesterId !== input.authorId) {
        yield* matched.messaging
          .postPrivateReply(
            matched.bindingKey,
            input.authorId,
            "Only the person who sent the original request can approve or deny this.",
          )
          .pipe(Effect.ignore);
        return { handled: true, decision: null };
      }

      matched.resolved = true;
      approvalsByToken.delete(matched.acceptToken);
      approvalsByToken.delete(matched.declineToken);
      const key = requestKey(matched.kind, matched.requestId);
      approvalsByRequestKey.delete(key);
      deletePersistedApproval(key);
      yield* matched.resolve(decision).pipe(Effect.ignore);
      if (matched.promptMessageId) {
        const suffix = decision === "accept" ? "✅ Approved" : "❌ Denied";
        yield* matched.messaging
          .editStatusMessage(matched.bindingKey, matched.promptMessageId, {
            text: `${matched.promptText}\n\n${suffix}`,
            buttons: [],
          })
          .pipe(Effect.ignore);
      }
      return { handled: true, decision };
    },
  );

  const interceptCancelMessage = Effect.fn("ExternalImBridge.interceptCancelMessage")(
    function* (input: {
      readonly connectionId: string;
      readonly chatId: string;
      readonly bindingKey?: string | null;
      readonly authorId: string;
      readonly text: string;
      readonly attachmentsCount?: number;
      readonly mentioned?: boolean;
      readonly messaging?: ExternalImMessagingPort;
    }): Effect.fn.Return<{ readonly cancelled: boolean }> {
      const activeMessaging = input.messaging ?? messaging;
      if ((input.attachmentsCount ?? 0) > 0) return { cancelled: false };
      if (
        !input.mentioned &&
        activeMessaging.everyMessageGroup?.(input.connectionId, input.chatId) === true
      ) {
        return { cancelled: false };
      }
      if (!CANCEL_TEXT.test(input.text.trim())) {
        return { cancelled: false };
      }

      let matchedRun: ExternalRunEntry | null = null;
      if (input.bindingKey) {
        const candidate = runsByKey.get(input.bindingKey);
        if (candidate && !candidate.stopped) matchedRun = candidate;
      }
      if (!matchedRun) {
        for (const candidate of runsByKey.values()) {
          if (candidate.stopped) continue;
          if (
            candidate.connectionId === input.connectionId &&
            (!candidate.requesterId || candidate.requesterId === input.authorId)
          ) {
            matchedRun = candidate;
            break;
          }
        }
      }

      let removedQueued = false;
      for (const [id, entry] of Array.from(queueEntries.entries())) {
        if (
          entry.connectionId === input.connectionId &&
          entry.chatId === input.chatId &&
          entry.authorId === input.authorId
        ) {
          if (entry.deliveryId) queueEntryIdByDeliveryId.delete(entry.deliveryId);
          queueEntries.delete(id);
          removedQueued = true;
        }
      }

      if (!matchedRun && !removedQueued) {
        return { cancelled: false };
      }

      if (matchedRun) {
        if (matchedRun.requesterId && matchedRun.requesterId !== input.authorId) {
          return { cancelled: false };
        }
        matchedRun.stopped = true;
        yield* matchedRun.onStop().pipe(Effect.ignore);
        yield* finishRun(matchedRun.bindingKey, "stopped", {
          summaryText: statusTextFor(
            matchedRun.bindingKey,
            "stopped",
            `${matchedRun.agentName} stopped.`,
            matchedRun.messaging,
          ),
          messaging: matchedRun.messaging,
        });
      } else if (input.bindingKey) {
        yield* activeMessaging
          .sendStatusUpdate(input.bindingKey, { type: "stopped" })
          .pipe(Effect.ignore);
      }
      return { cancelled: true };
    },
  );

  return {
    startRun,
    attachThread,
    updateProgress,
    finishRun,
    deliverFinalWithRetry,
    settleStatusPosts,
    statusMessageIdFor,
    findActiveRun,
    surfaceApproval,
    markApprovalResolvedExternally,
    handleInteractiveAction,
    admitExternalMessage,
    bindQueuedDelivery,
    markQueuedStarted,
    markQueuedFinished,
    markQueuedDeliveryStarted,
    markQueuedDeliveryFinished,
    getQueuedEntry,
    getQueuedEntryForDelivery,
    interceptApprovalReply,
    interceptCancelMessage,
    listPendingApprovals: () =>
      [...approvalsByRequestKey.values()].filter((approval) => !approval.resolved),
    recordReceivedReaction,
    clearReceivedReaction,
    clearConnectionReactions,
    listPersistedStatusPosts: () => [...storedPosts.values()],
    listReceivedReactions: () => [...receivedReactions.entries()],
    isQuietAnswer,
    resolveStatusTexts,
    statusTextFor,
    postsStatus,
    postsNotices,
    resolveFailureDelivery,
  };
});

export type ExternalImBridge = Effect.Success<ReturnType<typeof makeExternalImBridge>>;
