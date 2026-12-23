import { describe, expect, it, vi } from "vite-plus/test";
import { cleanAgentMessageText, redactSecrets, replaceSecretValueGroup } from "./redaction.ts";
import {
  buildWebSocketUrl,
  decodeAgentTaskMessages,
  decodeAgentTasks,
  decodeBotList,
  OpenBotRpcClient,
  type RpcSocketLike,
} from "./rpc-client.ts";

import {
  normalizeServerUrl,
  parseServerCredentialsInput,
  removeServer,
  setActiveServer,
  upsertServer,
} from "./session.ts";

class FakeSocket implements RpcSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.emit("close", { code: 1000 });
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as (event: unknown) => void);
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", undefined);
  }

  receive(frame: unknown): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe("obsidian-plugin secret redaction & citations", () => {
  it("redacts registered session tokens and common credentials", () => {
    replaceSecretValueGroup("test-session", [{ values: ["my-super-secret-session-token-123"] }]);
    try {
      expect(
        redactSecrets(
          "Token my-super-secret-session-token-123 and Bearer abcdefgh123456 and sk-ant-1234567890abcdef",
        ),
      ).toBe("Token [redacted] and [redacted] and [redacted]");
    } finally {
      replaceSecretValueGroup("test-session", []);
    }
  });

  it("cleans internal Codex citations while preserving code blocks", () => {
    const input =
      "See \u{e200}cite\u{e202}turn0search0\u{e201} `:codex-file-citation{path=a.ts}` and :codex-file-citation{path=notes/plan.md label=Plan}";
    expect(cleanAgentMessageText(input)).toBe(
      "See  `:codex-file-citation{path=a.ts}` and [Plan](<notes/plan.md>)",
    );
  });
});

describe("obsidian-plugin account & multi-server session helpers", () => {
  it("parses direct server URLs, hash pairing URLs, and hosted pairing URLs", () => {
    expect(normalizeServerUrl("http://localhost:3773/")).toBe("http://localhost:3773");
    expect(normalizeServerUrl("javascript:alert(1)")).toBeNull();

    expect(parseServerCredentialsInput("http://localhost:3773/#token=PAIR-1234", "")).toEqual({
      serverUrl: "http://localhost:3773",
      token: "PAIR-1234",
    });

    expect(
      parseServerCredentialsInput(
        "https://app.t3.codes/?host=https%3A%2F%2Fbox.ts.net&label=Work#token=PAIR-5678",
        "",
      ),
    ).toEqual({
      serverUrl: "https://box.ts.net",
      token: "PAIR-5678",
      label: "Work",
    });
  });

  it("supports upserting, switching, and removing saved servers", () => {
    const s1 = { id: "1", name: "Local", serverUrl: "http://localhost:3773", authToken: "tok-1" };
    const s2 = { id: "2", name: "VPS", serverUrl: "https://vps.example", authToken: "tok-2" };

    let session = upsertServer(null, s1);
    session = upsertServer(session, s2);
    expect(session.servers).toHaveLength(2);
    expect(session.activeServerId).toBe("2");

    session = setActiveServer(session, "1");
    expect(session.activeServerId).toBe("1");

    const afterRemove = removeServer(session, "1");
    expect(afterRemove?.activeServerId).toBe("2");
    expect(afterRemove ? removeServer(afterRemove, "2") : null).toBeNull();
  });
});

describe("obsidian-plugin OpenBotRpcClient protocol", () => {
  it("mints a WS ticket, subscribes to streams, acks chunks, and resolves RPC calls", async () => {
    let createdSocket: FakeSocket | null = null;
    let createdUrl = "";
    const client = new OpenBotRpcClient({
      fetch: (async (input) => {
        expect(String(input)).toBe("http://localhost:3773/api/auth/websocket-ticket");
        return new Response(JSON.stringify({ ticket: "ws-ticket-xyz" }), { status: 200 });
      }) as typeof fetch,
      createSocket: (url) => {
        createdUrl = url;
        createdSocket = new FakeSocket();
        return createdSocket;
      },
    });

    const botSnapshots: unknown[] = [];
    client.subscribe("openbot.bots.subscribe", {}, (value) => {
      botSnapshots.push(decodeBotList(value));
    });

    const connecting = client.connect("http://localhost:3773", "bearer-tok");
    await vi.waitFor(() => {
      expect(createdSocket).not.toBeNull();
    });
    expect(createdUrl).toBe(buildWebSocketUrl("http://localhost:3773", "ws-ticket-xyz"));
    createdSocket!.open();
    await connecting;

    const subFrame = JSON.parse(createdSocket!.sent[0] ?? "{}") as { id: string; tag: string };
    expect(subFrame.tag).toBe("openbot.bots.subscribe");

    createdSocket!.receive({
      _tag: "Chunk",
      requestId: subFrame.id,
      values: [{ bots: [{ id: "bot-1", name: "Ada", title: "Research" }] }],
    });
    expect(botSnapshots).toEqual([[{ id: "bot-1", name: "Ada", title: "Research" }]]);
    expect(JSON.parse(createdSocket!.sent[1] ?? "{}")).toEqual({
      _tag: "Ack",
      requestId: subFrame.id,
    });

    const callPromise = client.call("openbot.agentTasks.action", {
      _tag: "threadMessages",
      agentId: "bot-1",
      taskId: "task-1",
    });
    const callFrame = JSON.parse(createdSocket!.sent[2] ?? "{}") as { id: string };
    createdSocket!.receive({
      _tag: "Exit",
      requestId: callFrame.id,
      exit: {
        _tag: "Success",
        value: {
          messages: [{ id: "m1", role: "assistant", text: "Hello", createdAt: "2026-01-01" }],
        },
      },
    });
    const result = await callPromise;
    expect(decodeAgentTaskMessages(result)).toEqual([
      { id: "m1", role: "assistant", text: "Hello", createdAt: "2026-01-01" },
    ]);
    expect(
      decodeAgentTasks({
        tasks: [
          {
            id: "task-1",
            agentId: "bot-1",
            threadId: "openbot:task:task-1",
            title: "Main",
            state: "running",
            outcome: null,
            activeTurnId: "turn-1",
            progress: "Thinking...",
            error: null,
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
        ],
      }),
    ).toHaveLength(1);

    client.dispose();
  });
});
