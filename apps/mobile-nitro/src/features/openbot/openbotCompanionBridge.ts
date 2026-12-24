import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";

const WATCH_PROTOCOL_VERSION = 1;

export interface CompanionAgentSummary {
  readonly serverId: string;
  readonly id: string;
  readonly name: string;
  readonly server: string;
  readonly pinned: boolean;
  readonly unread: number;
  readonly state: "waiting" | "working" | "idle";
  readonly detail: string | null;
}

export interface CompanionChannelSummary {
  readonly serverId: string;
  readonly id: string;
  readonly name: string;
  readonly server: string;
  readonly unread: number;
  readonly working: boolean;
  readonly reply: string | null;
}

export interface CompanionWatchSnapshot {
  readonly version: typeof WATCH_PROTOCOL_VERSION;
  readonly state: "ready" | "locked" | "signedOut";
  readonly generatedAt: number;
  readonly live: boolean;
  readonly paused: boolean;
  readonly language: string;
  readonly servers: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly online: boolean;
    readonly watchKey?: string;
  }>;
  readonly agents: ReadonlyArray<CompanionAgentSummary>;
  readonly channels: ReadonlyArray<CompanionChannelSummary>;
}

export interface CompanionCarSnapshot {
  readonly version: 1;
  readonly generatedAt: number;
  readonly servers: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly online: boolean;
  }>;
  readonly agents: ReadonlyArray<
    Pick<CompanionAgentSummary, "serverId" | "id" | "name" | "unread">
  >;
  readonly channels: ReadonlyArray<
    Pick<CompanionChannelSummary, "serverId" | "id" | "name" | "unread">
  >;
}

export type WatchBridgeCommand =
  | { readonly type: "refresh"; readonly language?: string }
  | {
      readonly type: "send";
      readonly serverId: string;
      readonly agentId: string;
      readonly text: string;
    }
  | {
      readonly type: "sendChannel";
      readonly serverId: string;
      readonly channelId: string;
      readonly text: string;
    }
  | {
      readonly type: "approve" | "deny";
      readonly serverId: string;
      readonly agentId: string;
      readonly requestId: string;
    }
  | {
      readonly type: "stop";
      readonly serverId: string;
      readonly agentId: string;
      readonly turnId: string;
    }
  | { readonly type: "open" | "read"; readonly serverId: string; readonly agentId: string }
  | { readonly type: "readChannel"; readonly serverId: string; readonly channelId: string }
  | {
      readonly type: "widgetPush";
      readonly token: string;
      readonly environment: "production" | "development";
    }
  | { readonly type: "wearPush"; readonly token: string };

export interface CompanionTransportAdapter {
  updateWatchContext?(payload: string): void;
  updateCarSnapshot?(payload: string): void;
}

let adapter: CompanionTransportAdapter | null = null;
let lastWatchDigest: string | null = null;
let lastCarDigest: string | null = null;

export function registerCompanionTransportAdapter(next: CompanionTransportAdapter | null): void {
  adapter = next;
  lastWatchDigest = null;
  lastCarDigest = null;
}

export function decodeWatchBridgeCommand(raw: string): WatchBridgeCommand | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const type = record.type;
  if (type === "refresh") {
    return typeof record.language === "string" ? { type, language: record.language } : { type };
  }
  if (
    type === "widgetPush" &&
    typeof record.token === "string" &&
    (record.environment === "production" || record.environment === "development")
  ) {
    return { type, token: record.token, environment: record.environment };
  }
  if (type === "wearPush" && typeof record.token === "string") {
    return { type, token: record.token };
  }
  if (
    type === "sendChannel" &&
    typeof record.serverId === "string" &&
    typeof record.channelId === "string" &&
    typeof record.text === "string" &&
    record.text.trim().length > 0
  ) {
    return { type, serverId: record.serverId, channelId: record.channelId, text: record.text };
  }
  if (
    type === "readChannel" &&
    typeof record.serverId === "string" &&
    typeof record.channelId === "string"
  ) {
    return { type, serverId: record.serverId, channelId: record.channelId };
  }
  if (typeof record.serverId !== "string" || typeof record.agentId !== "string") return null;
  if (type === "send" && typeof record.text === "string" && record.text.trim().length > 0) {
    return { type, serverId: record.serverId, agentId: record.agentId, text: record.text };
  }
  if ((type === "approve" || type === "deny") && typeof record.requestId === "string") {
    return {
      type,
      serverId: record.serverId,
      agentId: record.agentId,
      requestId: record.requestId,
    };
  }
  if (type === "stop" && typeof record.turnId === "string") {
    return { type, serverId: record.serverId, agentId: record.agentId, turnId: record.turnId };
  }
  if (type === "open" || type === "read") {
    return { type, serverId: record.serverId, agentId: record.agentId };
  }
  return null;
}

export function buildCompanionWatchSnapshot(input: {
  readonly environmentId: EnvironmentId;
  readonly serverName: string;
  readonly online: boolean;
  readonly language: string;
  readonly watchKey?: string;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly channels: ReadonlyArray<OpenBotChannelSummary>;
  readonly now?: number;
}): CompanionWatchSnapshot {
  return {
    version: WATCH_PROTOCOL_VERSION,
    state: "ready",
    generatedAt: input.now ?? Date.now(),
    live: input.online,
    paused: false,
    language: input.language,
    servers: [
      {
        id: input.environmentId,
        name: input.serverName,
        online: input.online,
        ...(input.watchKey ? { watchKey: input.watchKey } : {}),
      },
    ],
    agents: input.bots.slice(0, 40).map((bot) => ({
      serverId: input.environmentId,
      id: bot.id,
      name: bot.name,
      server: input.serverName,
      pinned: false,
      unread: 0,
      state: "idle",
      detail: bot.title || null,
    })),
    channels: input.channels
      .filter((ch) => !ch.archived)
      .slice(0, 20)
      .map((channel) => ({
        serverId: input.environmentId,
        id: channel.id,
        name: channel.name,
        server: input.serverName,
        unread: channel.unreadCount,
        working: channel.activeTasks > 0,
        reply: channel.lastMessage?.text ?? null,
      })),
  };
}

export function buildCompanionCarSnapshot(watch: CompanionWatchSnapshot): CompanionCarSnapshot {
  return {
    version: 1,
    generatedAt: watch.generatedAt,
    servers: watch.servers.map(({ id, name, online }) => ({ id, name, online })),
    agents: watch.agents.map(({ serverId, id, name, unread }) => ({ serverId, id, name, unread })),
    channels: watch.channels.map(({ serverId, id, name, unread }) => ({
      serverId,
      id,
      name,
      unread,
    })),
  };
}

export function publishCompanionSnapshots(snapshot: CompanionWatchSnapshot): void {
  if (!adapter) return;
  const { generatedAt: _ts, ...stableWatch } = snapshot;
  const watchDigest = JSON.stringify(stableWatch);
  if (adapter.updateWatchContext && watchDigest !== lastWatchDigest) {
    lastWatchDigest = watchDigest;
    adapter.updateWatchContext(JSON.stringify(snapshot));
  }
  if (adapter.updateCarSnapshot) {
    const carSnapshot = buildCompanionCarSnapshot(snapshot);
    const { generatedAt: _carTs, ...stableCar } = carSnapshot;
    const carDigest = JSON.stringify(stableCar);
    if (carDigest !== lastCarDigest) {
      lastCarDigest = carDigest;
      adapter.updateCarSnapshot(JSON.stringify(carSnapshot));
    }
  }
}
