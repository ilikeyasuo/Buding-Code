import {
  shouldRetryThreadOutboxDelivery,
  threadOutboxRetryDelayMs,
} from "@t3tools/client-runtime/state/thread-outbox";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

export const OpenBotChannelOutboxState = Schema.Literals(["waiting", "sending", "failed"]);
export type OpenBotChannelOutboxState = typeof OpenBotChannelOutboxState.Type;

export const QueuedOpenBotChannelMessage = Schema.Struct({
  clientMessageId: Schema.String,
  environmentId: EnvironmentId,
  channelId: Schema.String,
  channelName: Schema.String,
  text: Schema.String,
  recipientAgentId: Schema.NullOr(Schema.String),
  replyToMessageId: Schema.NullOr(Schema.String),
  attachments: Schema.Array(ChatAttachment),
  createdAt: Schema.String,
  attempt: Schema.Number,
  state: OpenBotChannelOutboxState,
  error: Schema.NullOr(Schema.String),
  autoRetryOnReconnect: Schema.Boolean,
});
export type QueuedOpenBotChannelMessage = typeof QueuedOpenBotChannelMessage.Type;

export interface PersistedOpenBotChannelOutbox {
  readonly version: 1;
  readonly messages: ReadonlyArray<QueuedOpenBotChannelMessage>;
}

const decodeMessageOption = Schema.decodeUnknownOption(QueuedOpenBotChannelMessage);
const encodeMessageSync = Schema.encodeSync(QueuedOpenBotChannelMessage);

export const OPENBOT_CHANNEL_OUTBOX_MAX_RETRY_ATTEMPTS = 6;

export function decodePersistedOpenBotChannelOutbox(raw: string): {
  readonly messages: ReadonlyArray<QueuedOpenBotChannelMessage>;
  readonly dropped: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { messages: [], dropped: true };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("version" in parsed) ||
    parsed.version !== 1 ||
    !("messages" in parsed) ||
    !Array.isArray(parsed.messages)
  ) {
    return { messages: [], dropped: true };
  }
  const messages: QueuedOpenBotChannelMessage[] = [];
  for (const item of parsed.messages) {
    const decoded = decodeMessageOption(item);
    if (Option.isSome(decoded)) {
      messages.push(decoded.value);
    }
  }
  return { messages, dropped: messages.length !== parsed.messages.length };
}

export function encodePersistedOpenBotChannelOutbox(
  messages: ReadonlyArray<QueuedOpenBotChannelMessage>,
): string {
  return JSON.stringify({
    version: 1,
    messages: messages.map((message) => encodeMessageSync(message)),
  });
}

export interface OpenBotChannelOutboxStorage {
  readonly load: () => Promise<string | undefined>;
  readonly save: (serialized: string) => Promise<void>;
}

export interface EnqueueOpenBotChannelMessageInput {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly channelName: string;
  readonly text: string;
  readonly recipientAgentId: string | null;
  readonly replyToMessageId: string | null;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

export interface OpenBotChannelOutboxManagerOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly storage: OpenBotChannelOutboxStorage;
  readonly isEnvironmentConnected: (environmentId: EnvironmentId) => boolean;
  readonly deliver: (message: QueuedOpenBotChannelMessage) => Promise<void>;
  readonly describeError: (error: unknown) => Promise<string> | string;
  readonly onDelivered?: (message: QueuedOpenBotChannelMessage) => void;
  readonly now?: () => number;
  readonly randomId?: () => string;
  readonly scheduleTimer?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface OpenBotChannelOutboxManager {
  readonly messagesAtom: Atom.Writable<
    ReadonlyArray<QueuedOpenBotChannelMessage>,
    ReadonlyArray<QueuedOpenBotChannelMessage>
  >;
  readonly channelMessagesAtom: (
    environmentId: EnvironmentId,
    channelId: string,
  ) => Atom.Atom<ReadonlyArray<QueuedOpenBotChannelMessage>>;
  readonly start: () => Promise<void>;
  readonly enqueue: (input: EnqueueOpenBotChannelMessageInput) => QueuedOpenBotChannelMessage;
  readonly retry: (clientMessageId: string) => void;
  readonly discard: (clientMessageId: string) => void;
  readonly syncConnectedEnvironments: (connected: ReadonlySet<EnvironmentId>) => void;
  readonly clearEnvironment: (environmentId: EnvironmentId) => void;
  readonly flushWrites: () => Promise<void>;
}

function channelScopeKey(
  message: Pick<QueuedOpenBotChannelMessage, "environmentId" | "channelId">,
): string {
  return `${message.environmentId}:${message.channelId}`;
}

function defaultRandomId(): string {
  return `obc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createOpenBotChannelOutboxManager(
  options: OpenBotChannelOutboxManagerOptions,
): OpenBotChannelOutboxManager {
  const now = options.now ?? Date.now;
  const randomId = options.randomId ?? defaultRandomId;
  const scheduleTimer =
    options.scheduleTimer ??
    ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const messagesAtom = Atom.make<ReadonlyArray<QueuedOpenBotChannelMessage>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel("openbot:channel-outbox"),
  );

  const channelMessagesFamily = Atom.family((scopeKey: string) =>
    Atom.make((get) =>
      get(messagesAtom).filter((message) => channelScopeKey(message) === scopeKey),
    ),
  );

  let loaded = false;
  let loadPromise: Promise<void> | null = null;
  let connectedEnvironments: ReadonlySet<EnvironmentId> = new Set();
  const inFlightIds = new Set<string>();
  const discardedIds = new Set<string>();
  const retryTimers = new Map<string, unknown>();
  let writeChain: Promise<void> = Promise.resolve();
  let dirty = false;
  let writing = false;

  const readMessages = () => options.registry.get(messagesAtom);

  const setMessages = (next: ReadonlyArray<QueuedOpenBotChannelMessage>) => {
    options.registry.set(messagesAtom, next);
  };

  const clearRetryTimer = (clientMessageId: string) => {
    const existing = retryTimers.get(clientMessageId);
    if (existing !== undefined) {
      clearTimer(existing);
      retryTimers.delete(clientMessageId);
    }
  };

  const persist = (): Promise<void> => {
    dirty = true;
    if (!loaded) return writeChain;
    if (!writing) {
      writing = true;
      writeChain = writeChain
        .catch(() => undefined)
        .then(async () => {
          try {
            while (dirty) {
              dirty = false;
              const serialized = encodePersistedOpenBotChannelOutbox(readMessages());
              await options.storage.save(serialized);
            }
          } catch {
            // Keep in-memory queue functional even if disk persistence fails temporarily.
          } finally {
            writing = false;
          }
        });
    }
    return writeChain;
  };

  const updateMessage = (
    clientMessageId: string,
    patch: Partial<QueuedOpenBotChannelMessage>,
  ): QueuedOpenBotChannelMessage | undefined => {
    let updated: QueuedOpenBotChannelMessage | undefined;
    const next = readMessages().map((message) => {
      if (message.clientMessageId !== clientMessageId) return message;
      updated = { ...message, ...patch };
      return updated;
    });
    if (updated !== undefined) {
      setMessages(next);
    }
    return updated;
  };

  const removeMessage = (clientMessageId: string): boolean => {
    const current = readMessages();
    const next = current.filter((message) => message.clientMessageId !== clientMessageId);
    if (next.length === current.length) return false;
    setMessages(next);
    return true;
  };

  const pump = () => {
    if (!loaded) return;
    const blockedChannels = new Set<string>();
    for (const message of readMessages()) {
      const scope = channelScopeKey(message);
      if (blockedChannels.has(scope)) continue;
      blockedChannels.add(scope);
      if (message.state !== "waiting") continue;
      if (inFlightIds.has(message.clientMessageId)) continue;
      if (retryTimers.has(message.clientMessageId)) continue;
      if (!options.isEnvironmentConnected(message.environmentId)) continue;
      void deliverHead(message.clientMessageId);
    }
  };

  const deliverHead = async (clientMessageId: string) => {
    const current = readMessages().find((item) => item.clientMessageId === clientMessageId);
    if (!current || current.state !== "waiting" || inFlightIds.has(clientMessageId)) return;
    inFlightIds.add(clientMessageId);
    discardedIds.delete(clientMessageId);
    const sending = updateMessage(clientMessageId, { state: "sending", error: null });
    if (!sending) {
      inFlightIds.delete(clientMessageId);
      return;
    }
    void persist();

    try {
      await options.deliver(sending);
    } catch (error) {
      inFlightIds.delete(clientMessageId);
      if (discardedIds.delete(clientMessageId)) {
        pump();
        return;
      }
      const latest = readMessages().find((item) => item.clientMessageId === clientMessageId);
      if (!latest) {
        pump();
        return;
      }
      const retryable = shouldRetryThreadOutboxDelivery(error);
      if (!options.isEnvironmentConnected(latest.environmentId)) {
        updateMessage(clientMessageId, {
          state: "waiting",
          error: null,
          autoRetryOnReconnect: true,
        });
        void persist();
        pump();
        return;
      }
      const nextAttempt = latest.attempt + 1;
      if (retryable && nextAttempt <= OPENBOT_CHANNEL_OUTBOX_MAX_RETRY_ATTEMPTS) {
        updateMessage(clientMessageId, {
          state: "waiting",
          attempt: nextAttempt,
          error: null,
          autoRetryOnReconnect: true,
        });
        void persist();
        const delayMs = threadOutboxRetryDelayMs(nextAttempt);
        clearRetryTimer(clientMessageId);
        retryTimers.set(
          clientMessageId,
          scheduleTimer(() => {
            retryTimers.delete(clientMessageId);
            pump();
          }, delayMs),
        );
        return;
      }
      const message = await Promise.resolve(options.describeError(error)).catch(() =>
        error instanceof Error ? error.message : "Could not send the message.",
      );
      updateMessage(clientMessageId, {
        state: "failed",
        attempt: nextAttempt,
        error: message,
        autoRetryOnReconnect: retryable,
      });
      void persist();
      pump();
      return;
    }

    inFlightIds.delete(clientMessageId);
    discardedIds.delete(clientMessageId);
    clearRetryTimer(clientMessageId);
    removeMessage(clientMessageId);
    void persist();
    options.onDelivered?.(sending);
    pump();
  };

  const start = (): Promise<void> => {
    loadPromise ??= (async () => {
      let restored: ReadonlyArray<QueuedOpenBotChannelMessage> = [];
      let shouldPersist = false;
      try {
        const raw = await options.storage.load();
        if (raw !== undefined && raw.length > 0) {
          const decoded = decodePersistedOpenBotChannelOutbox(raw);
          shouldPersist = decoded.dropped;
          restored = decoded.messages.map((message) => {
            if (message.state === "sending") {
              shouldPersist = true;
              return { ...message, state: "waiting", error: null };
            }
            return message;
          });
        }
      } catch {
        restored = [];
      }
      const existing = readMessages();
      const existingIds = new Set(existing.map((item) => item.clientMessageId));
      const merged = [
        ...restored.filter((item) => !existingIds.has(item.clientMessageId)),
        ...existing,
      ];
      setMessages(merged);
      loaded = true;
      if (shouldPersist || dirty || existing.length > 0) {
        await persist();
      }
      pump();
    })();
    return loadPromise;
  };

  const enqueue = (input: EnqueueOpenBotChannelMessageInput): QueuedOpenBotChannelMessage => {
    const message: QueuedOpenBotChannelMessage = {
      clientMessageId: randomId(),
      environmentId: input.environmentId,
      channelId: input.channelId,
      channelName: input.channelName,
      text: input.text,
      recipientAgentId: input.recipientAgentId,
      replyToMessageId: input.replyToMessageId,
      attachments: [...input.attachments],
      createdAt: new Date(now()).toISOString(),
      attempt: 0,
      state: "waiting",
      error: null,
      autoRetryOnReconnect: true,
    };
    setMessages([...readMessages(), message]);
    void persist();
    if (!loaded) {
      void start();
    } else {
      pump();
    }
    return message;
  };

  const retry = (clientMessageId: string): void => {
    const existing = readMessages().find((item) => item.clientMessageId === clientMessageId);
    if (!existing || existing.state === "sending") return;
    clearRetryTimer(clientMessageId);
    updateMessage(clientMessageId, {
      state: "waiting",
      attempt: 0,
      error: null,
      autoRetryOnReconnect: true,
    });
    void persist();
    pump();
  };

  const discard = (clientMessageId: string): void => {
    clearRetryTimer(clientMessageId);
    if (inFlightIds.has(clientMessageId)) {
      discardedIds.add(clientMessageId);
    }
    if (removeMessage(clientMessageId)) {
      void persist();
      pump();
    }
  };

  const syncConnectedEnvironments = (connected: ReadonlySet<EnvironmentId>): void => {
    const reconnected = new Set<EnvironmentId>();
    for (const id of connected) {
      if (!connectedEnvironments.has(id)) {
        reconnected.add(id);
      }
    }
    connectedEnvironments = new Set(connected);
    if (reconnected.size === 0) return;

    let changed = false;
    const next = readMessages().map((message) => {
      if (!reconnected.has(message.environmentId)) return message;
      clearRetryTimer(message.clientMessageId);
      if (message.state === "failed" && message.autoRetryOnReconnect) {
        changed = true;
        return { ...message, state: "waiting" as const, attempt: 0, error: null };
      }
      return message;
    });
    if (changed) {
      setMessages(next);
      void persist();
    }
    pump();
  };

  const clearEnvironment = (environmentId: EnvironmentId): void => {
    const current = readMessages();
    const removed = current.filter((message) => message.environmentId === environmentId);
    if (removed.length === 0) return;
    for (const message of removed) {
      clearRetryTimer(message.clientMessageId);
      if (inFlightIds.has(message.clientMessageId)) {
        discardedIds.add(message.clientMessageId);
      }
    }
    setMessages(current.filter((message) => message.environmentId !== environmentId));
    void persist();
  };

  return {
    messagesAtom,
    channelMessagesAtom: (environmentId, channelId) =>
      channelMessagesFamily(`${environmentId}:${channelId}`),
    start,
    enqueue,
    retry,
    discard,
    syncConnectedEnvironments,
    clearEnvironment,
    flushWrites: () => writeChain,
  };
}
