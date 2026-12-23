import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import { requireOptionalNativeModule, type NativeModule } from "expo";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";

export const WATCH_PROTOCOL_VERSION = 1;

export interface WatchLinkState {
  readonly supported: boolean;
  readonly paired: boolean;
  readonly installed: boolean;
  readonly reachable: boolean;
}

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

export interface WatchBridgeResult {
  readonly ok: boolean;
  readonly error?: "inactive" | "offline" | "locked" | "failed" | "timeout" | "asleep";
  readonly message?: string;
  readonly snapshot?: string;
}

declare class OpenBotWatchNativeModule extends NativeModule<{
  onWatchCommand: (event: { id: string; command: string }) => void;
  onWatchState: (event: WatchLinkState) => void;
}> {
  readonly supported: boolean;
  state(): WatchLinkState;
  updateContext(payload: string): void;
  respond(id: string, result: string): void;
}

declare class OpenBotCarPlayNativeModule extends NativeModule<{
  onCarPlayCommand: (event: { command: string }) => void;
  onCarPlayState: (event: { connected: boolean }) => void;
  onCarPlaySpeech: (event: { token: string; done: boolean }) => void;
}> {
  connected(): boolean;
  update(snapshot: string): void;
  show(screen: string | null): void;
  alert(alert: string): void;
  speak(token: string, text: string, language: string): void;
  stopSpeaking(): void;
  ready?(): void;
}

const NO_WATCH: WatchLinkState = {
  supported: false,
  paired: false,
  installed: false,
  reachable: false,
};

let watchState: WatchLinkState = NO_WATCH;
let carConnected = false;
let watchInstalledFlag = false;
let carInstalledFlag = false;
let lastWatchKey: string | null = null;
let lastCarKey: string | null = null;
const watchListeners = new Set<() => void>();
const carListeners = new Set<() => void>();
let watchHandler: ((command: WatchBridgeCommand) => Promise<WatchBridgeResult>) | null = null;
let carHandler: ((command: Record<string, unknown>) => void) | null = null;

function getWatchModule(): OpenBotWatchNativeModule | null {
  try {
    return requireOptionalNativeModule<OpenBotWatchNativeModule>("OpenBotWatch");
  } catch {
    return null;
  }
}

function getCarModule(): OpenBotCarPlayNativeModule | null {
  try {
    const moduleName = Platform.OS === "android" ? "OpenBotAndroidAuto" : "OpenBotCarPlay";
    return requireOptionalNativeModule<OpenBotCarPlayNativeModule>(moduleName);
  } catch {
    return null;
  }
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

export function installOpenBotCompanions(): void {
  const watchNative = getWatchModule();
  if (watchNative && !watchInstalledFlag) {
    watchInstalledFlag = true;
    watchNative.addListener("onWatchState", (next) => {
      watchState = next;
      for (const listener of watchListeners) listener();
    });
    watchNative.addListener("onWatchCommand", ({ id, command }) => {
      const decoded = decodeWatchBridgeCommand(command);
      if (!decoded || !watchHandler) {
        watchNative.respond(id, JSON.stringify({ ok: false, error: "failed", message: "" }));
        return;
      }
      void watchHandler(decoded)
        .catch((): WatchBridgeResult => ({ ok: false, error: "failed", message: "" }))
        .then((result) => watchNative.respond(id, JSON.stringify(result)));
    });
    try {
      watchState = watchNative.state();
    } catch {
      watchState = NO_WATCH;
    }
  }

  const carNative = getCarModule();
  if (carNative && !carInstalledFlag) {
    carInstalledFlag = true;
    carNative.addListener("onCarPlayState", ({ connected }) => {
      carConnected = connected;
      for (const listener of carListeners) listener();
    });
    carNative.addListener("onCarPlayCommand", ({ command }) => {
      if (!carHandler) return;
      try {
        const parsed: unknown = JSON.parse(command);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          carHandler(parsed as Record<string, unknown>);
        }
      } catch {
        // Ignore malformed native commands.
      }
    });
    try {
      carConnected = carNative.connected();
      carNative.ready?.();
    } catch {
      carConnected = false;
    }
  }
}

export function setOpenBotWatchCommandHandler(
  next: (command: WatchBridgeCommand) => Promise<WatchBridgeResult>,
): () => void {
  watchHandler = next;
  return () => {
    if (watchHandler === next) watchHandler = null;
  };
}

export function setOpenBotCarCommandHandler(
  next: (command: Record<string, unknown>) => void,
): () => void {
  carHandler = next;
  return () => {
    if (carHandler === next) carHandler = null;
  };
}

export function publishCompanionSnapshots(snapshot: CompanionWatchSnapshot): void {
  const { generatedAt: _ts, ...stableWatch } = snapshot;
  const watchKey = JSON.stringify(stableWatch);
  const watchNative = getWatchModule();
  if (watchNative && watchKey !== lastWatchKey) {
    lastWatchKey = watchKey;
    watchNative.updateContext(JSON.stringify(snapshot));
  }
  const carNative = getCarModule();
  if (carNative) {
    const carSnapshot = buildCompanionCarSnapshot(snapshot);
    const { generatedAt: _carTs, ...stableCar } = carSnapshot;
    const carKey = JSON.stringify(stableCar);
    if (carKey !== lastCarKey) {
      lastCarKey = carKey;
      carNative.update(JSON.stringify(carSnapshot));
    }
  }
}

export function useOpenBotWatchState(): WatchLinkState {
  return useSyncExternalStore(
    (listener) => {
      watchListeners.add(listener);
      return () => {
        watchListeners.delete(listener);
      };
    },
    () => watchState,
  );
}

export function useOpenBotCarConnected(): boolean {
  return useSyncExternalStore(
    (listener) => {
      carListeners.add(listener);
      return () => {
        carListeners.delete(listener);
      };
    },
    () => carConnected,
  );
}
