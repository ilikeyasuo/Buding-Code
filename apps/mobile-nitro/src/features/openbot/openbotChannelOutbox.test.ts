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
} from "./openbotChannelOutboxCore.ts";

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

describe("openbotChannelOutboxCore (mobile-nitro)", () => {
  it("persists queued channel sends while offline and flushes in FIFO order on reconnect", async () => {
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
      describeError: () => "Send failed",
    });

    await manager.start();
    const first = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-1",
      channelName: "general",
      text: "Hello offline 1",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    const second = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-1",
      channelName: "general",
      text: "Hello offline 2",
      recipientAgentId: "bot-2",
      replyToMessageId: "m-1",
      attachments: [],
    });
    await manager.flushWrites();

    expect(delivered).toEqual([]);
    expect(
      registry.get(manager.channelMessagesAtom(ENV_A, "ch-1")).map((m) => m.clientMessageId),
    ).toEqual([first.clientMessageId, second.clientMessageId]);
    expect(decodePersistedOpenBotChannelOutbox(storage.current ?? "").messages).toHaveLength(2);

    connected = true;
    manager.syncConnectedEnvironments(new Set([ENV_A]));
    await flushMicrotasks();
    await manager.flushWrites();

    expect(delivered).toEqual(["Hello offline 1", "Hello offline 2"]);
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-1"))).toEqual([]);
    expect(decodePersistedOpenBotChannelOutbox(storage.current ?? "").messages).toEqual([]);
  });

  it("handles retry, discard, and environment removal cleanly", async () => {
    const registry = AtomRegistry.make();
    const storage = memoryStorage();
    let fail = true;
    const deliver = vi.fn(async () => {
      if (fail) {
        throw { _tag: "OrchestrationDispatchCommandError", message: "Invalid message" };
      }
    });

    const manager = createOpenBotChannelOutboxManager({
      registry,
      storage,
      isEnvironmentConnected: () => true,
      deliver,
      describeError: () => "Invalid message",
    });

    await manager.start();
    const item = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-2",
      channelName: "alerts",
      text: "Ping",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    await flushMicrotasks();

    const failed = registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"));
    expect(failed[0]?.state).toBe("failed");
    expect(failed[0]?.error).toBe("Invalid message");

    fail = false;
    manager.retry(item.clientMessageId);
    await flushMicrotasks();
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"))).toEqual([]);

    fail = true;
    const second = manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-2",
      channelName: "alerts",
      text: "Drop me",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    await flushMicrotasks();
    manager.discard(second.clientMessageId);
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-2"))).toEqual([]);

    manager.enqueue({
      environmentId: ENV_A,
      channelId: "ch-3",
      channelName: "cleanup",
      text: "Will clear with env",
      recipientAgentId: null,
      replyToMessageId: null,
      attachments: [],
    });
    await flushMicrotasks();
    manager.clearEnvironment(ENV_A);
    expect(registry.get(manager.messagesAtom)).toEqual([]);
  });

  it("re-queues transient failures after exhausting backoff when environment reconnects", async () => {
    const registry = AtomRegistry.make();
    const persisted: ReadonlyArray<QueuedOpenBotChannelMessage> = [
      {
        clientMessageId: "c-1",
        environmentId: ENV_A,
        channelId: "ch-4",
        channelName: "retry",
        text: "Flaky message",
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
    const timers: Array<() => void> = [];
    let connected = true;
    let shouldThrow = true;

    const manager = createOpenBotChannelOutboxManager({
      registry,
      storage,
      isEnvironmentConnected: () => connected,
      deliver: async () => {
        if (shouldThrow) {
          throw { _tag: "ConnectionTransientError", message: "Timeout" };
        }
      },
      describeError: () => "Timed out",
      scheduleTimer: (callback) => {
        timers.push(callback);
        return callback;
      },
      clearTimer: () => undefined,
    });

    await manager.start();
    await flushMicrotasks();
    while (timers.length > 0) {
      timers.shift()!();
      await flushMicrotasks();
    }

    const afterExhausted = registry.get(manager.channelMessagesAtom(ENV_A, "ch-4"));
    expect(afterExhausted[0]?.state).toBe("failed");
    expect(afterExhausted[0]?.attempt).toBe(OPENBOT_CHANNEL_OUTBOX_MAX_RETRY_ATTEMPTS + 1);
    expect(afterExhausted[0]?.autoRetryOnReconnect).toBe(true);

    // Drop and reconnect: autoRetryOnReconnect resets it to waiting and delivers it.
    connected = false;
    manager.syncConnectedEnvironments(new Set());
    shouldThrow = false;
    connected = true;
    manager.syncConnectedEnvironments(new Set([ENV_A]));
    await flushMicrotasks();
    expect(registry.get(manager.channelMessagesAtom(ENV_A, "ch-4"))).toEqual([]);
  });
});
