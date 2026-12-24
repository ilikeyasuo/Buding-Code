import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createOpenBotChannelOutboxManager,
  decodePersistedOpenBotChannelOutbox,
  encodePersistedOpenBotChannelOutbox,
  OPENBOT_CHANNEL_OUTBOX_MAX_RETRY_ATTEMPTS,
  type OpenBotChannelOutboxStorage,
  type QueuedOpenBotChannelMessage,
} from "./openbotChannelOutboxCore";

const ENV_A = EnvironmentId.make("env-a");

function memoryStorage(
  initial?: string,
): OpenBotChannelOutboxStorage & { current: string | undefined } {
  const store = {
    current: initial,
    load: async () => store.current,
    save: async (serialized: string) => {
      store.current = serialized;
    },
  };
  return store;
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe("openbotChannelOutboxCore (mobile)", () => {
  it("persists queued channel messages offline and flushes them in FIFO order on reconnect", async () => {
    const registry = AtomRegistry.make();
    const storage = memoryStorage();
    let connected = false;
    const delivered: string[] = [];

    const manager = createOpenBotChannelOutboxManager({
      registry,
      storage,
      isEnvironmentConnected: () => connected,
      deliver: async (message) => {
        delivered.push(message.text);
      },
      describeError: (error) => (error instanceof Error ? error.message : "Failed"),
    });

    await manager.start();
    const first = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-1",
      channelName: "general",
      text: "First offline message",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    const second = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-1",
      channelName: "general",
      text: "Second offline message",
      recipientAgentId: "bot-1",
      replyToMessageId: "msg-0",
      attachments: [],
    });
    await manager.flushWrites();

    expect(delivered).toEqual([]);
    expect(
      registry.get(manager.channelMessagesAtom(ENV_A, "ch-1")).map((m) => m.clientMessageId),
    ).toEqual([first.clientMessageId, second.clientMessageId]);
    expect(storage.current).toBeDefined();
    expect(decodePersistedOpenBotChannelOutbox(storage.current!).messages).toHaveLength(2);

    connected = true;
    manager.syncConnectedEnvironments(new Set([ENV_A]));
    await flushMicrotasks();
    await manager.flushWrites();

    expect(delivered).toEqual(["First offline message", "Second offline message"]);
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-1"))).toEqual([]);
    expect(decodePersistedOpenBotChannelOutbox(storage.current!).messages).toEqual([]);
  });

  it("marks non-retryable failures as failed and supports manual retry and discard", async () => {
    const registry = AtomRegistry.make();
    const storage = memoryStorage();
    let shouldFail = true;
    const deliver = vi.fn(async () => {
      if (shouldFail) {
        throw { _tag: "EnvironmentAuthorizationError", message: "Forbidden" };
      }
    });

    const manager = createOpenBotChannelOutboxManager({
      registry,
      storage,
      isEnvironmentConnected: () => true,
      deliver,
      describeError: () => "Not authorized to post.",
    });

    await manager.start();
    const queued = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-2",
      channelName: "ops",
      text: "Deploy now",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    await flushMicrotasks();

    const failed = registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.state).toBe("failed");
    expect(failed[0]?.error).toBe("Not authorized to post.");
    expect(failed[0]?.autoRetryOnReconnect).toBe(false);

    shouldFail = false;
    manager.retry(queued.clientMessageId);
    await flushMicrotasks();
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"))).toEqual([]);
    expect(deliver).toHaveBeenCalledTimes(2);

    shouldFail = true;
    const doomed = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-2",
      channelName: "ops",
      text: "Discard me",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    await flushMicrotasks();
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"))[0]?.state).toBe("failed");

    manager.discard(doomed.clientMessageId);
    await manager.flushWrites();
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"))).toEqual([]);
  });

  it("retries transient transport errors with backoff and resets stuck sending items on reload", async () => {
    const registry = AtomRegistry.make();
    const persisted: ReadonlyArray<QueuedOpenBotChannelMessage> = [
      {
        clientMessageId: "persisted-1",
        environmentId: ENV_A,
        channelId: "ch-3",
        channelName: "dev",
        text: "Recovered after crash",
        recipientAgentId: null,
        replyToMessageId: null,
        attachments: [],
        createdAt: "2026-12-23T00:00:00.000Z",
        attempt: 0,
        state: "sending",
        error: null,
        autoRetryOnReconnect: true,
      },
    ];
    const storage = memoryStorage(encodePersistedOpenBotChannelOutbox(persisted));
    const timers: Array<{ callback: () => void; delayMs: number }> = [];
    let attempts = 0;

    const manager = createOpenBotChannelOutboxManager({
      registry,
      storage,
      isEnvironmentConnected: () => true,
      deliver: async () => {
        attempts += 1;
        if (attempts <= OPENBOT_CHANNEL_OUTBOX_MAX_RETRY_ATTEMPTS) {
          throw { _tag: "ConnectionTransientError", message: "Socket dropped" };
        }
      },
      describeError: () => "Connection lost",
      scheduleTimer: (callback, delayMs) => {
        const entry = { callback, delayMs };
        timers.push(entry);
        return entry;
      },
      clearTimer: () => undefined,
    });

    await manager.start();
    await flushMicrotasks();

    // Every transient failure schedules exponential backoff until the final retry succeeds.
    while (timers.length > 0) {
      const next = timers.shift()!;
      next.callback();
      await flushMicrotasks();
    }

    expect(attempts).toBe(OPENBOT_CHANNEL_OUTBOX_MAX_RETRY_ATTEMPTS + 1);
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-3"))).toEqual([]);
  });
});
