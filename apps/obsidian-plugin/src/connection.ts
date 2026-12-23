// oxlint-disable effecttsgo/extends-native-error, effecttsgo/global-date, effecttsgo/global-timers -- Standalone Obsidian plugin runs outside the Effect runtime.
import { obsidianFetch, type SavedServer } from "./account.ts";
import {
  decodeAgentTaskMessages,
  decodeAgentTasks,
  decodeBotList,
  isDynamicRecord,
  isString,
  OpenBotRpcClient,
  type RpcAgentTask,
  type RpcAgentTaskMessage,
} from "./rpc-client.ts";
import { t } from "./text.ts";

export interface ClientAgentSummary {
  readonly id: string;
  readonly name: string;
  readonly title: string;
}

export interface ConversationAttachment {
  readonly name: string;
}

export interface ConversationMessage {
  readonly id: string;
  readonly turnId?: string;
  readonly author: "user" | "assistant" | "system";
  text: string;
  readonly itemType?: string;
  readonly createdAt?: string;
  readonly status?: "streaming" | "completed";
  readonly attachments?: readonly ConversationAttachment[];
  readonly senderName?: string;
  readonly isError?: boolean;
}

export interface ConversationSnapshot {
  readonly agentId: string;
  threadId: string | null;
  activeTurnId: string | null;
  revision: number;
  messages: ConversationMessage[];
}

export type RemoteTeamEvent =
  | { readonly type: "agents-changed"; readonly agents: ClientAgentSummary[] }
  | { readonly type: "turn-started"; readonly agentId: string }
  | { readonly type: "turn-completed"; readonly agentId: string }
  | { readonly type: "conversation-invalidated"; readonly agentId: string }
  | {
      readonly type: "conversation-delta";
      readonly agentId: string;
      readonly threadId: string;
      readonly turnId: string;
      readonly messageId: string;
      readonly delta: string;
      readonly itemType?: string;
      readonly createdAt?: string;
      readonly revision: number;
    };

interface ConnectionEvents {
  expired(): void;
  offline(): void;
  resync(): void;
  event(event: RemoteTeamEvent): void;
}

export class PanelError extends Error {}

function pickAgentTask(tasks: readonly RpcAgentTask[], agentId: string): RpcAgentTask | null {
  const open = tasks.filter((task) => task.agentId === agentId && task.state !== "closed");
  if (open.length === 0) return null;
  const active = open.find((task) => task.state === "running" || task.state === "queued");
  if (active) return active;
  return open.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

function mapTaskMessages(
  messages: readonly RpcAgentTaskMessage[],
  task: RpcAgentTask | null,
): ConversationMessage[] {
  const mapped: ConversationMessage[] = messages.map((item) => ({
    id: item.id,
    author: item.role,
    text: item.text,
    createdAt: item.createdAt,
    ...(item.role === "assistant" ? { itemType: "agentMessage" } : {}),
    ...(item.role === "system" ? { isError: true } : {}),
  }));
  if (task && task.outcome === "failed" && task.error) {
    const errorId = `task-error:${task.id}:${task.updatedAt}`;
    if (!mapped.some((entry) => entry.author === "system" && entry.text === task.error)) {
      mapped.push({
        id: errorId,
        author: "system",
        text: task.error,
        isError: true,
      });
    }
  }
  return mapped;
}

export function connectServer(server: SavedServer, events: ConnectionEvents) {
  let ready = false;
  let connecting = false;
  let closed = false;
  let revision = 0;
  let botsLoaded = false;
  let currentAgents: ClientAgentSummary[] = [];
  let currentTasks: RpcAgentTask[] = [];
  const previousTasksByAgent = new Map<string, RpcAgentTask>();
  const progressSentByTurn = new Map<string, string>();
  let resolveInitialBots: (() => void) | null = null;

  const rpc = new OpenBotRpcClient({ fetch: obsidianFetch });
  const unsubscribes: Array<() => void> = [];

  unsubscribes.push(
    rpc.onStatus((status) => {
      if (closed) return;
      if (status.phase === "connected") {
        const wasReady = ready;
        ready = true;
        if (wasReady) events.resync();
      } else if (status.phase === "auth-limited") {
        ready = false;
        events.expired();
      } else if (status.phase === "error") {
        if (status.error.startsWith("Authentication failed")) {
          ready = false;
          events.expired();
        } else if (ready) {
          ready = false;
          events.offline();
        }
      }
    }),
  );

  unsubscribes.push(
    rpc.subscribe("openbot.bots.subscribe", {}, (value) => {
      if (closed) return;
      const decoded = decodeBotList(value)
        .filter((bot) => !bot.hiddenAt)
        .map((bot) => ({ id: bot.id, name: bot.name, title: bot.title }));
      currentAgents = decoded;
      botsLoaded = true;
      resolveInitialBots?.();
      resolveInitialBots = null;
      if (ready) events.event({ type: "agents-changed", agents: decoded });
    }),
  );

  unsubscribes.push(
    rpc.subscribe("openbot.agentTasks", {}, (value) => {
      if (closed) return;
      const nextTasks = decodeAgentTasks(value);
      currentTasks = nextTasks;
      if (!ready) return;

      const agentIds = new Set<string>([
        ...previousTasksByAgent.keys(),
        ...nextTasks.map((task) => task.agentId),
      ]);

      for (const agentId of agentIds) {
        const prev = previousTasksByAgent.get(agentId) ?? null;
        const next = pickAgentTask(nextTasks, agentId);
        if (next) previousTasksByAgent.set(agentId, next);
        else previousTasksByAgent.delete(agentId);

        if (!prev && !next) continue;

        const prevRunning = prev?.state === "running" || prev?.state === "queued";
        const nextRunning = next?.state === "running" || next?.state === "queued";

        if (!prevRunning && nextRunning) {
          events.event({ type: "turn-started", agentId });
        }

        if (next && nextRunning && next.progress && next.activeTurnId) {
          const turnKey = `${next.id}:${next.activeTurnId}`;
          const prevProgress = progressSentByTurn.get(turnKey) ?? "";
          if (next.progress !== prevProgress) {
            if (next.progress.startsWith(prevProgress)) {
              const delta = next.progress.slice(prevProgress.length);
              if (delta) {
                progressSentByTurn.set(turnKey, next.progress);
                revision += 1;
                events.event({
                  type: "conversation-delta",
                  agentId,
                  threadId: next.threadId,
                  turnId: next.activeTurnId,
                  messageId: `progress:${turnKey}`,
                  delta,
                  itemType: "agentMessage",
                  createdAt: next.updatedAt || new Date().toISOString(),
                  revision,
                });
              }
            } else {
              progressSentByTurn.set(turnKey, next.progress);
              events.event({ type: "conversation-invalidated", agentId });
            }
          }
        }

        if (prevRunning && !nextRunning) {
          if (prev?.activeTurnId) progressSentByTurn.delete(`${prev.id}:${prev.activeTurnId}`);
          events.event({ type: "turn-completed", agentId });
        } else if (
          prev?.id !== next?.id ||
          prev?.updatedAt !== next?.updatedAt ||
          prev?.state !== next?.state
        ) {
          events.event({ type: "conversation-invalidated", agentId });
        }
      }
    }),
  );

  async function waitForInitialBots(): Promise<void> {
    if (botsLoaded) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        resolveInitialBots = null;
        resolve();
      }, 2_500);
      resolveInitialBots = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  return {
    get ready() {
      return ready;
    },
    get connecting() {
      return connecting;
    },
    networkRestored(): void {
      rpc.networkRestored();
    },
    async connect(): Promise<void> {
      connecting = true;
      ready = false;
      try {
        await rpc.connect(server.serverUrl, server.authToken);
        ready = true;
        await waitForInitialBots();
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message.includes("HTTP 401") || message.includes("HTTP 403")) {
          throw new PanelError(t("extension.obsidian.authFailed"));
        }
        throw new PanelError(t("server.install.offline", { name: server.name }));
      } finally {
        connecting = false;
      }
    },
    async agents(): Promise<ClientAgentSummary[]> {
      await waitForInitialBots();
      return currentAgents;
    },
    async conversation(agentId: string): Promise<ConversationSnapshot> {
      const task = pickAgentTask(currentTasks, agentId);
      revision += 1;
      if (!task) {
        return {
          agentId,
          threadId: null,
          activeTurnId: null,
          revision,
          messages: [],
        };
      }
      const result = await rpc.call("openbot.agentTasks.action", {
        _tag: "threadMessages",
        agentId,
        taskId: task.id,
      });
      const messages = mapTaskMessages(decodeAgentTaskMessages(result), task);
      return {
        agentId,
        threadId: task.threadId,
        activeTurnId:
          task.state === "running" || task.state === "queued"
            ? (task.activeTurnId ?? task.id)
            : null,
        revision,
        messages,
      };
    },
    async send(agentId: string, text: string, clientMessageId: string): Promise<void> {
      const existingTask = pickAgentTask(currentTasks, agentId);
      const action = existingTask
        ? {
            _tag: "message",
            agentId,
            taskId: existingTask.id,
            text,
            clientMessageId,
            idempotencyKey: clientMessageId,
          }
        : {
            _tag: "start",
            agentId,
            brief: text,
            origin: "user",
            clientMessageId,
            idempotencyKey: clientMessageId,
          };
      const response = await rpc.call("openbot.agentTasks.action", action);
      if (isDynamicRecord(response) && isDynamicRecord(response.task)) {
        const [decoded] = decodeAgentTasks({ tasks: [response.task] });
        if (decoded && isString(decoded.id)) {
          currentTasks = [...currentTasks.filter((entry) => entry.id !== decoded.id), decoded];
          previousTasksByAgent.set(agentId, decoded);
        }
      }
    },
    async close(): Promise<void> {
      closed = true;
      ready = false;
      resolveInitialBots?.();
      resolveInitialBots = null;
      for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
      rpc.dispose();
    },
  };
}

export type Connection = ReturnType<typeof connectServer>;
