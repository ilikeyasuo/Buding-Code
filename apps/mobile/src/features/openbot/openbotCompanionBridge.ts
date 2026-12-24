import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  openBotDirectThreads,
  openBotReadState,
} from "@t3tools/client-runtime/state/thread-status";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  openBotChannelReadAll,
  type OpenBotChannelSummary,
} from "@t3tools/contracts/openbotChannels";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule, type NativeModule } from "expo";
import { getLocale } from "gt-react-native";
import { AppState, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { openbotShortcutHref } from "../shortcuts/appShortcuts";
import { isOpenBotScopeLocked } from "./openbotAppLockLogic";
import { openbotAppLockAtom } from "./openbotAppLockStore";

const WATCH_PROTOCOL_VERSION = 1;
const SNAPSHOT_DEBOUNCE_MS = 400;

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

let lastWatchKey: string | null = null;
let lastCarKey: string | null = null;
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

function decodeWatchBridgeCommand(raw: string): WatchBridgeCommand | null {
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

function buildCompanionCarSnapshot(watch: CompanionWatchSnapshot): CompanionCarSnapshot {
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

function publishCompanionSnapshots(snapshot: CompanionWatchSnapshot): void {
  const { generatedAt: _ts, ...stableWatch } = snapshot;
  const watchKey = JSON.stringify(stableWatch);
  const watchNative = getWatchModule();
  if (watchNative && watchKey !== lastWatchKey) {
    lastWatchKey = watchKey;
    try {
      watchNative.updateContext(JSON.stringify(snapshot));
    } catch {
      // Ignore transient native failures on backgrounded sessions.
    }
  }
  const carNative = getCarModule();
  if (carNative) {
    const carSnapshot = buildCompanionCarSnapshot(snapshot);
    const { generatedAt: _carTs, ...stableCar } = carSnapshot;
    const carKey = JSON.stringify(stableCar);
    if (carKey !== lastCarKey) {
      lastCarKey = carKey;
      try {
        carNative.update(JSON.stringify(carSnapshot));
      } catch {
        // Ignore transient native failures on backgrounded sessions.
      }
    }
  }
}

interface CompanionEnvironmentSnapshotSource {
  readonly environmentId: EnvironmentId;
  readonly serverName: string;
  readonly online: boolean;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly channels: ReadonlyArray<OpenBotChannelSummary>;
}

const companionSourcesAtom = Atom.make((get) => {
  const lockState = get(openbotAppLockAtom);
  const locked = isOpenBotScopeLocked(lockState, "app");
  const sources: CompanionEnvironmentSnapshotSource[] = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    const online = presentation.connection.phase === "connected";
    const botsResult = get(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
    const channelsResult = get(serverEnvironment.openbotChannelsLive({ environmentId, input: {} }));
    const bots = AsyncResult.isSuccess(botsResult)
      ? botsResult.value.bots.filter((bot) => bot.hiddenAt == null)
      : [];
    const channels = AsyncResult.isSuccess(channelsResult)
      ? channelsResult.value.channels.filter((channel) => !channel.archived)
      : [];
    sources.push({
      environmentId,
      serverName: presentation.entry.target.label,
      online,
      bots,
      channels,
    });
  }
  return { locked, sources };
}).pipe(Atom.withLabel("mobile:openbot-companion-sources"));

function currentCompanionSnapshot(now = Date.now()): CompanionWatchSnapshot {
  const { locked, sources } = appAtomRegistry.get(companionSourcesAtom);
  let language = "en";
  try {
    language = getLocale() || "en";
  } catch {
    language = "en";
  }
  if (locked) {
    return {
      version: WATCH_PROTOCOL_VERSION,
      state: "locked",
      generatedAt: now,
      live: false,
      paused: AppState.currentState !== "active",
      language,
      servers: [],
      agents: [],
      channels: [],
    };
  }
  const agents: CompanionAgentSummary[] = [];
  const channels: CompanionChannelSummary[] = [];
  for (const source of sources) {
    for (const bot of source.bots) {
      if (agents.length >= 40) break;
      agents.push({
        serverId: source.environmentId,
        id: bot.id,
        name: bot.name,
        server: source.serverName,
        pinned: false,
        unread: 0,
        state: "idle",
        detail: bot.title || null,
      });
    }
    for (const channel of source.channels) {
      if (channels.length >= 20) break;
      channels.push({
        serverId: source.environmentId,
        id: channel.id,
        name: channel.name,
        server: source.serverName,
        unread: channel.unreadCount,
        working: channel.activeTasks > 0,
        reply: channel.lastMessage?.text ?? null,
      });
    }
  }
  return {
    version: WATCH_PROTOCOL_VERSION,
    state: "ready",
    generatedAt: now,
    live: sources.some((source) => source.online),
    paused: AppState.currentState !== "active",
    language,
    servers: sources.map((source) => ({
      id: source.environmentId,
      name: source.serverName,
      online: source.online,
    })),
    agents,
    channels,
  };
}

function isEnvironmentOnline(environmentId: EnvironmentId): boolean {
  const presentation = appAtomRegistry
    .get(environmentPresentations.presentationsAtom)
    .get(environmentId);
  return presentation?.connection.phase === "connected";
}

function publishAndReturnSnapshot(): WatchBridgeResult {
  const snapshot = currentCompanionSnapshot();
  publishCompanionSnapshots(snapshot);
  return { ok: true, snapshot: JSON.stringify(snapshot) };
}

async function handleWatchCommand(
  command: WatchBridgeCommand,
  navigate: (href: string) => void,
): Promise<WatchBridgeResult> {
  if (isOpenBotScopeLocked(appAtomRegistry.get(openbotAppLockAtom), "app")) {
    return { ok: false, error: "locked" };
  }
  if (command.type === "refresh") {
    return publishAndReturnSnapshot();
  }
  if (command.type === "widgetPush" || command.type === "wearPush") {
    return { ok: false, error: "failed" };
  }
  const environmentId = EnvironmentId.make(command.serverId);
  if (command.type === "open") {
    navigate(
      openbotShortcutHref({
        kind: "bot",
        environmentId,
        id: command.agentId,
        title: "",
      }),
    );
    return { ok: true };
  }
  if (!isEnvironmentOnline(environmentId)) {
    return { ok: false, error: "offline" };
  }
  if (command.type === "sendChannel") {
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendOpenBotChannelMessage,
      {
        environmentId,
        input: {
          channelId: command.channelId,
          text: command.text,
          recipientAgentId: null,
          replyToMessageId: null,
          attachments: [],
        },
      },
      { reportFailure: false },
    );
    if (outcome._tag === "Failure") {
      return { ok: false, error: "failed", message: String(squashAtomCommandFailure(outcome)) };
    }
    return publishAndReturnSnapshot();
  }
  if (command.type === "readChannel") {
    const channelsResult = appAtomRegistry.get(
      serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
    );
    const channel = AsyncResult.isSuccess(channelsResult)
      ? channelsResult.value.channels.find((item) => item.id === command.channelId)
      : undefined;
    if (!channel) return { ok: false, error: "inactive" };
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.markOpenBotChannelRead,
      { environmentId, input: openBotChannelReadAll(channel) },
      { reportFailure: false },
    );
    if (outcome._tag === "Failure") {
      return { ok: false, error: "failed", message: String(squashAtomCommandFailure(outcome)) };
    }
    return publishAndReturnSnapshot();
  }
  if (command.type === "read") {
    const botsResult = appAtomRegistry.get(
      serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    );
    const bot = AsyncResult.isSuccess(botsResult)
      ? botsResult.value.bots.find((item) => item.id === command.agentId)
      : undefined;
    if (!bot) return { ok: false, error: "inactive" };
    const shells = appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom);
    const markersResult = appAtomRegistry.get(
      serverEnvironment.openbotUnread({ environmentId, input: {} }),
    );
    const markers = AsyncResult.isSuccess(markersResult) ? markersResult.value : [];
    const read = openBotReadState(
      openBotDirectThreads(shells)(environmentId, bot),
      bot.id,
      markers,
    );
    for (const marker of read.marked) {
      await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.changeOpenBotUnread,
        {
          environmentId,
          input: {
            _tag: "read",
            botId: bot.id,
            threadId: marker.threadId,
            token: marker.token,
            lastReadMessageId: marker.messageId,
          },
        },
        { reportFailure: false },
      );
    }
    return publishAndReturnSnapshot();
  }
  return { ok: false, error: "inactive" };
}

function handleCarCommand(
  command: Record<string, unknown>,
  navigate: (href: string) => void,
): void {
  if (command.type === "refresh") {
    publishCompanionSnapshots(currentCompanionSnapshot());
    return;
  }
  if (command.type !== "row" || typeof command.target !== "object" || command.target === null) {
    return;
  }
  const target = command.target as Record<string, unknown>;
  const serverId = typeof target.serverId === "string" ? target.serverId.trim() : "";
  if (!serverId) return;
  const environmentId = EnvironmentId.make(serverId);
  if (target.kind === "channel" && typeof target.channelId === "string" && target.channelId) {
    navigate(
      openbotShortcutHref({
        kind: "channel",
        environmentId,
        id: target.channelId,
        title: "",
      }),
    );
    return;
  }
  if (
    (target.kind === "talk" || target.kind === "wait" || target.kind === "agent") &&
    typeof target.agentId === "string" &&
    target.agentId
  ) {
    navigate(
      openbotShortcutHref({
        kind: "bot",
        environmentId,
        id: target.agentId,
        title: "",
      }),
    );
  }
}

/**
 * Connects Watch (watchOS / Wear OS) and Car (CarPlay / Android Auto) native modules to the
 * mobile app lifecycle: streams OpenBot environment/bot/channel snapshots and dispatches commands.
 */
export function installOpenBotCompanionRuntime(navigate: (href: string) => void): () => void {
  const watchNative = getWatchModule();
  const carNative = getCarModule();
  const disposers: Array<() => void> = [];

  const nextWatchHandler = (command: WatchBridgeCommand) => handleWatchCommand(command, navigate);
  const nextCarHandler = (command: Record<string, unknown>) => handleCarCommand(command, navigate);
  watchHandler = nextWatchHandler;
  carHandler = nextCarHandler;
  disposers.push(() => {
    if (watchHandler === nextWatchHandler) watchHandler = null;
    if (carHandler === nextCarHandler) carHandler = null;
  });

  if (watchNative) {
    const commandSub = watchNative.addListener("onWatchCommand", ({ id, command }) => {
      const decoded = decodeWatchBridgeCommand(command);
      if (!decoded || !watchHandler) {
        watchNative.respond(id, JSON.stringify({ ok: false, error: "failed", message: "" }));
        return;
      }
      void watchHandler(decoded)
        .catch((): WatchBridgeResult => ({ ok: false, error: "failed", message: "" }))
        .then((result) => watchNative.respond(id, JSON.stringify(result)));
    });
    disposers.push(() => commandSub.remove());
  }

  if (carNative) {
    const commandSub = carNative.addListener("onCarPlayCommand", ({ command }) => {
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
    disposers.push(() => commandSub.remove());
    try {
      carNative.ready?.();
    } catch {
      // Non-fatal if CarPlay / Android Auto is not connected yet.
    }
  }

  if (watchNative || carNative) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedulePublish = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        publishCompanionSnapshots(currentCompanionSnapshot());
      }, SNAPSHOT_DEBOUNCE_MS);
    };
    const unsubscribeSources = appAtomRegistry.subscribe(companionSourcesAtom, schedulePublish);
    const appStateSub = AppState.addEventListener("change", schedulePublish);
    schedulePublish();
    disposers.push(() => {
      unsubscribeSources();
      appStateSub.remove();
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  return () => {
    lastWatchKey = null;
    lastCarKey = null;
    for (const dispose of disposers) dispose();
  };
}
