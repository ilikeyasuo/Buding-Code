// oxlint-disable effecttsgo/global-fetch, effecttsgo/global-timers -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import { isBoolean, isDynamicRecord, isNumber, isString } from "./protocol.ts";

export const ORCHESTRATION_PROTOCOL_VERSION = 2;

export interface RpcBotSummary {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly avatarUrl: string | null;
  readonly avatarHue: number | null;
  readonly avatarColor?: string | null;
  readonly chatColor?: string | null;
  readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
  readonly access?: "full" | "workspace";
  readonly taskLimit?: 1 | 2 | 3 | 4 | null;
  readonly busyMessageMode?: "queue" | "steer" | null;
  readonly fastMode?: boolean;
  readonly hiddenAt?: string | null;
  readonly marketplaceSource?: { readonly listingId?: string } | null;
}

export interface RpcChannelPreview {
  readonly authorName: string;
  readonly text: string;
  readonly at: string;
  readonly status?: string;
}

export interface RpcChannelSummary {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly leadAgentId: string | null;
  readonly members: readonly { readonly agentId: string }[];
  readonly unreadCount: number;
  readonly activeTasks: number;
  readonly lastMessage: RpcChannelPreview | null;
}

export interface RpcChannelMessage {
  readonly id: string;
  readonly channelId: string;
  readonly sequence: number;
  readonly own?: boolean;
  readonly author: {
    readonly kind: "member" | "agent" | "coordinator";
    readonly id: string;
    readonly name: string;
  };
  readonly taskId: string | null;
  readonly superseded: boolean;
  readonly message: {
    readonly id?: string;
    readonly author: string;
    readonly text: string;
    readonly status?: string;
    readonly itemType?: string;
    readonly createdAt?: string;
  };
}

export interface RpcChannelTask {
  readonly id: string;
  readonly ownerAgentId: string | null;
  readonly state: string;
  readonly error: string | null;
}

export interface RpcChannelWorkStep {
  readonly id: string;
  readonly agentId: string;
  readonly label: string;
  readonly status: string;
}

export interface RpcChannelPage {
  readonly channel: {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly leadAgentId: string | null;
    readonly members: readonly { readonly agentId: string }[];
  };
  readonly messages: readonly RpcChannelMessage[];
  readonly tasks: readonly RpcChannelTask[];
  readonly workingSteps?: readonly RpcChannelWorkStep[];
  readonly throughSequence: number;
}

export interface RpcAgentTask {
  readonly id: string;
  readonly agentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly state: "queued" | "running" | "idle" | "closed";
  readonly outcome: "completed" | "failed" | "interrupted" | null;
  readonly activeTurnId: string | null;
  readonly progress: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RpcAgentTaskMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAt: string;
}

export interface RpcSidebarPin {
  readonly kind: "agent" | "channel";
  readonly id: string;
}

export type RpcConnectionPhase =
  | "disconnected"
  | "connecting"
  | "connected"
  | "auth-limited"
  | "error";

export interface RpcConnectionStatus {
  readonly phase: RpcConnectionPhase;
  readonly error: string;
}

export function buildWebSocketUrl(serverUrl: string, wsTicket: string): string {
  const parsed = new URL(serverUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = `${parsed.pathname.replace(/\/+$/u, "")}/ws`;
  parsed.search = "";
  parsed.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL_VERSION));
  parsed.searchParams.set("wsTicket", wsTicket);
  return parsed.toString();
}

export function decodeRpcExitError(exit: unknown): string {
  if (!isDynamicRecord(exit) || exit._tag !== "Failure" || !Array.isArray(exit.cause)) {
    return "RPC request failed.";
  }
  for (const item of exit.cause) {
    if (!isDynamicRecord(item)) continue;
    if (item._tag === "Fail") {
      if (isString(item.error)) return item.error;
      if (isDynamicRecord(item.error) && isString(item.error.message)) return item.error.message;
    }
    if (item._tag === "Die") {
      if (isString(item.defect)) return item.defect;
      if (isDynamicRecord(item.defect) && isString(item.defect.message)) return item.defect.message;
    }
  }
  return "RPC request failed.";
}

export function decodeBotList(value: unknown): RpcBotSummary[] {
  if (!isDynamicRecord(value) || !Array.isArray(value.bots)) return [];
  return value.bots.flatMap((entry): RpcBotSummary[] => {
    if (!isDynamicRecord(entry) || !isString(entry.id) || !isString(entry.name)) return [];
    const ms = isDynamicRecord(entry.marketplaceSource) ? entry.marketplaceSource : null;
    const runtimeMode =
      entry.runtimeMode === "approval-required" ||
      entry.runtimeMode === "auto-accept-edits" ||
      entry.runtimeMode === "auto" ||
      entry.runtimeMode === "full-access"
        ? entry.runtimeMode
        : undefined;
    const access =
      entry.access === "full" || entry.access === "workspace" ? entry.access : undefined;
    const taskLimit =
      entry.taskLimit === 1 ||
      entry.taskLimit === 2 ||
      entry.taskLimit === 3 ||
      entry.taskLimit === 4 ||
      entry.taskLimit === null
        ? entry.taskLimit
        : undefined;
    const busyMessageMode =
      entry.busyMessageMode === "queue" ||
      entry.busyMessageMode === "steer" ||
      entry.busyMessageMode === null
        ? entry.busyMessageMode
        : undefined;
    return [
      {
        id: entry.id,
        name: entry.name,
        title: isString(entry.title) ? entry.title : "",
        avatarUrl: isString(entry.avatarUrl) ? entry.avatarUrl : null,
        avatarHue: isNumber(entry.avatarHue) ? entry.avatarHue : null,
        ...(isString(entry.avatarColor) ? { avatarColor: entry.avatarColor } : {}),
        ...(isString(entry.chatColor) ? { chatColor: entry.chatColor } : {}),
        ...(runtimeMode !== undefined ? { runtimeMode } : {}),
        ...(access !== undefined ? { access } : {}),
        ...(taskLimit !== undefined ? { taskLimit } : {}),
        ...(busyMessageMode !== undefined ? { busyMessageMode } : {}),
        ...(isBoolean(entry.fastMode) ? { fastMode: entry.fastMode } : {}),
        ...(isString(entry.hiddenAt) ? { hiddenAt: entry.hiddenAt } : {}),
        ...(ms && isString(ms.listingId) ? { marketplaceSource: { listingId: ms.listingId } } : {}),
      },
    ];
  });
}

export function decodeChannelList(value: unknown): RpcChannelSummary[] {
  if (!isDynamicRecord(value) || !Array.isArray(value.channels)) return [];
  return value.channels.flatMap((entry): RpcChannelSummary[] => {
    if (!isDynamicRecord(entry) || !isString(entry.id) || !isString(entry.name)) return [];
    const members = Array.isArray(entry.members)
      ? entry.members.flatMap((m) =>
          isDynamicRecord(m) && isString(m.agentId) ? [{ agentId: m.agentId }] : [],
        )
      : [];
    const lm = isDynamicRecord(entry.lastMessage) ? entry.lastMessage : null;
    const lastMessage: RpcChannelPreview | null =
      lm && isString(lm.authorName) && isString(lm.text) && isString(lm.at)
        ? {
            authorName: lm.authorName,
            text: lm.text,
            at: lm.at,
            ...(isString(lm.status) ? { status: lm.status } : {}),
          }
        : null;
    return [
      {
        id: entry.id,
        name: entry.name,
        title: isString(entry.title) ? entry.title : "",
        archived: isBoolean(entry.archived) ? entry.archived : false,
        createdAt: isString(entry.createdAt) ? entry.createdAt : "",
        leadAgentId: isString(entry.leadAgentId) ? entry.leadAgentId : null,
        members,
        unreadCount: isNumber(entry.unreadCount) ? entry.unreadCount : 0,
        activeTasks: isNumber(entry.activeTasks) ? entry.activeTasks : 0,
        lastMessage,
      },
    ];
  });
}

export function decodeChannelPage(value: unknown): RpcChannelPage | null {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.channel)) return null;
  const ch = value.channel;
  if (!isString(ch.id) || !isString(ch.name)) return null;
  const members = Array.isArray(ch.members)
    ? ch.members.flatMap((m) =>
        isDynamicRecord(m) && isString(m.agentId) ? [{ agentId: m.agentId }] : [],
      )
    : [];
  const messages: RpcChannelMessage[] = Array.isArray(value.messages)
    ? value.messages.flatMap((entry): RpcChannelMessage[] => {
        if (
          !isDynamicRecord(entry) ||
          !isString(entry.id) ||
          !isString(entry.channelId) ||
          !isNumber(entry.sequence) ||
          !isDynamicRecord(entry.author) ||
          !isString(entry.author.kind) ||
          !isString(entry.author.id) ||
          !isString(entry.author.name) ||
          !isDynamicRecord(entry.message) ||
          !isString(entry.message.author) ||
          !isString(entry.message.text)
        ) {
          return [];
        }
        const kind =
          entry.author.kind === "member" ||
          entry.author.kind === "agent" ||
          entry.author.kind === "coordinator"
            ? entry.author.kind
            : "agent";
        return [
          {
            id: entry.id,
            channelId: entry.channelId,
            sequence: entry.sequence,
            ...(isBoolean(entry.own) ? { own: entry.own } : {}),
            author: { kind, id: entry.author.id, name: entry.author.name },
            taskId: isString(entry.taskId) ? entry.taskId : null,
            superseded: entry.superseded === true,
            message: {
              ...(isString(entry.message.id) ? { id: entry.message.id } : {}),
              author: entry.message.author,
              text: entry.message.text,
              ...(isString(entry.message.status) ? { status: entry.message.status } : {}),
              ...(isString(entry.message.itemType) ? { itemType: entry.message.itemType } : {}),
              ...(isString(entry.message.createdAt) ? { createdAt: entry.message.createdAt } : {}),
            },
          },
        ];
      })
    : [];
  const tasks: RpcChannelTask[] = Array.isArray(value.tasks)
    ? value.tasks.flatMap((entry): RpcChannelTask[] => {
        if (!isDynamicRecord(entry) || !isString(entry.id) || !isString(entry.state)) return [];
        return [
          {
            id: entry.id,
            ownerAgentId: isString(entry.ownerAgentId) ? entry.ownerAgentId : null,
            state: entry.state,
            error: isString(entry.error) ? entry.error : null,
          },
        ];
      })
    : [];
  const workingSteps: RpcChannelWorkStep[] = Array.isArray(value.workingSteps)
    ? value.workingSteps.flatMap((entry): RpcChannelWorkStep[] => {
        if (
          !isDynamicRecord(entry) ||
          !isString(entry.id) ||
          !isString(entry.agentId) ||
          !isString(entry.label) ||
          !isString(entry.status)
        ) {
          return [];
        }
        return [
          {
            id: entry.id,
            agentId: entry.agentId,
            label: entry.label,
            status: entry.status,
          },
        ];
      })
    : [];
  return {
    channel: {
      id: ch.id,
      name: ch.name,
      title: isString(ch.title) ? ch.title : "",
      leadAgentId: isString(ch.leadAgentId) ? ch.leadAgentId : null,
      members,
    },
    messages,
    tasks,
    ...(workingSteps.length > 0 ? { workingSteps } : {}),
    throughSequence: isNumber(value.throughSequence) ? value.throughSequence : 0,
  };
}

export function decodeAgentTasks(value: unknown): RpcAgentTask[] {
  if (!isDynamicRecord(value) || !Array.isArray(value.tasks)) return [];
  return value.tasks.flatMap((entry): RpcAgentTask[] => {
    if (
      !isDynamicRecord(entry) ||
      !isString(entry.id) ||
      !isString(entry.agentId) ||
      !isString(entry.threadId) ||
      !isString(entry.title) ||
      !isString(entry.state)
    ) {
      return [];
    }
    const state =
      entry.state === "queued" ||
      entry.state === "running" ||
      entry.state === "idle" ||
      entry.state === "closed"
        ? entry.state
        : "idle";
    const outcome =
      entry.outcome === "completed" || entry.outcome === "failed" || entry.outcome === "interrupted"
        ? entry.outcome
        : null;
    return [
      {
        id: entry.id,
        agentId: entry.agentId,
        threadId: entry.threadId,
        title: entry.title,
        state,
        outcome,
        activeTurnId: isString(entry.activeTurnId) ? entry.activeTurnId : null,
        progress: isString(entry.progress) ? entry.progress : null,
        error: isString(entry.error) ? entry.error : null,
        createdAt: isString(entry.createdAt) ? entry.createdAt : "",
        updatedAt: isString(entry.updatedAt) ? entry.updatedAt : "",
      },
    ];
  });
}

export function decodeAgentTaskMessages(value: unknown): RpcAgentTaskMessage[] {
  if (!isDynamicRecord(value) || !Array.isArray(value.messages)) return [];
  return value.messages.flatMap((entry): RpcAgentTaskMessage[] => {
    if (
      !isDynamicRecord(entry) ||
      !isString(entry.id) ||
      !isString(entry.role) ||
      !isString(entry.text)
    ) {
      return [];
    }
    const role =
      entry.role === "user" || entry.role === "assistant" || entry.role === "system"
        ? entry.role
        : "assistant";
    return [
      {
        id: entry.id,
        role,
        text: entry.text,
        createdAt: isString(entry.createdAt) ? entry.createdAt : "",
      },
    ];
  });
}

export function decodeSidebarPins(value: unknown): RpcSidebarPin[] {
  if (!isDynamicRecord(value) || !Array.isArray(value.items)) return [];
  return value.items.flatMap((entry): RpcSidebarPin[] => {
    if (!isDynamicRecord(entry) || !isString(entry.id) || !isString(entry.kind)) return [];
    const kind =
      entry.kind === "channel"
        ? "channel"
        : entry.kind === "agent" || entry.kind === "bot"
          ? "agent"
          : null;
    if (!kind) return [];
    return [{ kind, id: entry.id }];
  });
}

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

interface ActiveStream {
  readonly tag: string;
  readonly payload: unknown;
  readonly onValue: (value: unknown) => void;
  readonly onError?: (error: Error) => void;
}

export interface RpcSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number }) => void): void;
}

export interface OpenBotRpcClientTransport {
  readonly fetch?: typeof fetch;
  readonly createSocket?: (url: string) => RpcSocketLike;
}

const SOCKET_OPEN_READY_STATE = 1;
const PING_INTERVAL_MS = 10_000;
const MIN_RECONNECT_MS = 1_500;
const MAX_RECONNECT_MS = 15_000;

export class OpenBotRpcClient {
  private readonly fetchImpl: typeof fetch;
  private readonly createSocket: (url: string) => RpcSocketLike;
  private serverUrl = "";
  private authToken = "";
  private socket: RpcSocketLike | null = null;
  private nextId = 1;
  private connectSeq = 0;
  private readonly pendingCalls = new Map<string, PendingCall>();
  private readonly activeStreams = new Map<string, ActiveStream>();
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectDelayMs = MIN_RECONNECT_MS;
  private disposed = false;
  private status: RpcConnectionStatus = { phase: "disconnected", error: "" };
  private readonly statusListeners = new Set<(status: RpcConnectionStatus) => void>();

  constructor(transport?: OpenBotRpcClientTransport) {
    this.fetchImpl = transport?.fetch ?? ((input, init) => fetch(input, init));
    this.createSocket = transport?.createSocket ?? ((url) => new WebSocket(url));
  }

  getStatus(): RpcConnectionStatus {
    return this.status;
  }

  onStatus(listener: (status: RpcConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private setStatus(next: RpcConnectionStatus): void {
    if (this.status.phase === next.phase && this.status.error === next.error) return;
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  async connect(serverUrl: string, authToken: string): Promise<void> {
    const seq = ++this.connectSeq;
    this.serverUrl = serverUrl.trim().replace(/\/+$/u, "");
    this.authToken = authToken.trim();
    this.disposed = false;
    this.clearTimers();
    this.closeSocket(false);

    if (!this.serverUrl || !this.authToken) {
      this.setStatus({ phase: "disconnected", error: "" });
      return;
    }

    this.setStatus({ phase: "connecting", error: "" });

    try {
      const ticket = await this.mintWebSocketTicket(this.serverUrl, this.authToken);
      if (this.disposed || seq !== this.connectSeq) return;
      await this.openSocket(buildWebSocketUrl(this.serverUrl, ticket), seq);
    } catch (error) {
      if (this.disposed || seq !== this.connectSeq) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("HTTP 401") || message.includes("HTTP 403")) {
        const isBridgeToken = this.authToken.startsWith("obcb_");
        this.setStatus({
          phase: isBridgeToken ? "auth-limited" : "error",
          error: isBridgeToken
            ? "Connected with a bridge-only token (obcb_...). Use a Buding-Code session Bearer token to enable Side Panel chat and X replies."
            : `Authentication failed (${message}).`,
        });
        return;
      }
      this.setStatus({ phase: "error", error: message });
      this.scheduleReconnect(seq);
    }
  }

  disconnect(): void {
    this.connectSeq += 1;
    this.disposed = true;
    this.clearTimers();
    this.closeSocket(false);
    this.setStatus({ phase: "disconnected", error: "" });
  }

  dispose(): void {
    this.connectSeq += 1;
    this.disposed = true;
    this.clearTimers();
    this.closeSocket(true);
    this.setStatus({ phase: "disconnected", error: "" });
  }

  call(tag: string, payload: unknown): Promise<unknown> {
    if (!this.socket || this.socket.readyState !== SOCKET_OPEN_READY_STATE) {
      return Promise.reject(new Error("Not connected to Buding-Code server."));
    }
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      this.pendingCalls.set(id, { resolve, reject });
      this.sendFrame({ _tag: "Request", id, tag, payload, headers: [] });
    });
  }

  subscribe(
    tag: string,
    payload: unknown,
    onValue: (value: unknown) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const id = String(this.nextId++);
    const stream: ActiveStream = {
      tag,
      payload,
      onValue,
      ...(onError ? { onError } : {}),
    };
    this.activeStreams.set(id, stream);
    if (this.socket && this.socket.readyState === SOCKET_OPEN_READY_STATE) {
      this.sendFrame({ _tag: "Request", id, tag, payload, headers: [] });
    }
    return () => {
      if (!this.activeStreams.delete(id)) return;
      if (this.socket && this.socket.readyState === SOCKET_OPEN_READY_STATE) {
        this.sendFrame({ _tag: "Interrupt", requestId: id });
      }
    };
  }

  private async mintWebSocketTicket(serverUrl: string, authToken: string): Promise<string> {
    const response = await this.fetchImpl(`${serverUrl}/api/auth/websocket-ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authToken}`,
        "content-type": "application/json",
      },
      body: "{}",
      cache: "no-store",
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const detail =
        isDynamicRecord(parsed) && isString(parsed.message)
          ? `: ${parsed.message}`
          : isDynamicRecord(parsed) && isString(parsed.error)
            ? `: ${parsed.error}`
            : "";
      throw new Error(`HTTP ${response.status}${detail}`);
    }
    if (!isDynamicRecord(parsed) || !isString(parsed.ticket) || !parsed.ticket.trim()) {
      throw new Error("Server returned an invalid WebSocket ticket response.");
    }
    return parsed.ticket;
  }

  private openSocket(wsUrl: string, seq: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = this.createSocket(wsUrl);
      this.socket = ws;
      let opened = false;

      ws.addEventListener("open", () => {
        if (this.socket !== ws || seq !== this.connectSeq) {
          ws.close();
          return;
        }
        opened = true;
        this.reconnectDelayMs = MIN_RECONNECT_MS;
        this.setStatus({ phase: "connected", error: "" });
        this.startPing();
        // Re-subscribe all registered streams on (re)connect.
        for (const [id, stream] of this.activeStreams) {
          this.sendFrame({
            _tag: "Request",
            id,
            tag: stream.tag,
            payload: stream.payload,
            headers: [],
          });
        }
        resolve();
      });

      ws.addEventListener("message", (event) => {
        if (this.socket !== ws || seq !== this.connectSeq || !isString(event.data)) return;
        this.handleFrame(event.data);
      });

      ws.addEventListener("error", () => {
        if (seq !== this.connectSeq) return;
        if (!opened) {
          reject(new Error("Could not connect WebSocket to Buding-Code server."));
        }
      });

      ws.addEventListener("close", (event) => {
        if (this.socket !== ws) return;
        this.socket = null;
        this.clearPing();
        for (const [id, pending] of this.pendingCalls) {
          this.pendingCalls.delete(id);
          pending.reject(new Error("WebSocket connection closed."));
        }
        if (seq !== this.connectSeq) return;
        if (!opened) {
          reject(new Error(`WebSocket closed before opening (code ${event.code}).`));
          return;
        }
        if (!this.disposed) {
          this.setStatus({
            phase: "error",
            error: "Connection to Buding-Code dropped. Reconnecting…",
          });
          this.scheduleReconnect(seq);
        }
      });
    });
  }

  private handleFrame(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return;
    }
    const envelopes = Array.isArray(parsed) ? parsed : [parsed];
    for (const envelope of envelopes) {
      this.handleEnvelope(envelope);
    }
  }

  private handleEnvelope(message: unknown): void {
    if (!isDynamicRecord(message) || !isString(message._tag)) return;

    switch (message._tag) {
      case "Pong":
        return;
      case "Chunk": {
        const requestId = String(message.requestId ?? "");
        const stream = this.activeStreams.get(requestId);
        if (!stream || !Array.isArray(message.values)) return;
        for (const value of message.values) {
          stream.onValue(value);
        }
        this.sendFrame({ _tag: "Ack", requestId });
        return;
      }
      case "Exit": {
        const requestId = String(message.requestId ?? "");
        const pending = this.pendingCalls.get(requestId);
        if (pending) {
          this.pendingCalls.delete(requestId);
          if (isDynamicRecord(message.exit) && message.exit._tag === "Success") {
            pending.resolve(message.exit.value);
          } else {
            pending.reject(new Error(decodeRpcExitError(message.exit)));
          }
          return;
        }
        const stream = this.activeStreams.get(requestId);
        if (stream && isDynamicRecord(message.exit) && message.exit._tag === "Failure") {
          stream.onError?.(new Error(decodeRpcExitError(message.exit)));
        }
        return;
      }
      case "Defect": {
        this.setStatus({ phase: "error", error: "Server reported an RPC protocol error." });
        return;
      }
      default:
        return;
    }
  }

  private sendFrame(frame: Record<string, unknown>): void {
    if (!this.socket || this.socket.readyState !== SOCKET_OPEN_READY_STATE) return;
    this.socket.send(JSON.stringify(frame));
  }

  private startPing(): void {
    this.clearPing();
    this.pingTimer = setInterval(() => {
      this.sendFrame({ _tag: "Ping" });
    }, PING_INTERVAL_MS);
  }

  private clearPing(): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private clearTimers(): void {
    this.clearPing();
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private closeSocket(clearStreams: boolean): void {
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
    }
    for (const [id, pending] of this.pendingCalls) {
      this.pendingCalls.delete(id);
      pending.reject(new Error("Disconnected."));
    }
    if (clearStreams) {
      this.activeStreams.clear();
    }
  }

  private scheduleReconnect(seq: number): void {
    if (this.disposed || seq !== this.connectSeq || !this.serverUrl || !this.authToken) return;
    if (this.reconnectTimer !== undefined) return;
    const wait = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.disposed || seq !== this.connectSeq) return;
      void this.connect(this.serverUrl, this.authToken);
    }, wait);
  }
}
