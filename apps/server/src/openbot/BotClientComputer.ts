import { OPENBOT_LOCAL_MEMBER_ID, OpenBotChannelError } from "@t3tools/contracts";
import {
  ClientComputerHub,
  RemoteComputerUse,
  remoteComputerUseId,
  type ClientComputer,
  type ClientComputerHubTiming,
  type RemoteComputerUseAgent,
  type RemoteComputerUseDriver,
} from "@t3tools/openbot-vendor/client-computer";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type {
  OpenBotClientComputerAction,
  OpenBotClientComputerCommand,
  OpenBotClientComputerCommandResult,
  OpenBotClientComputerDevice,
  OpenBotClientComputerDeviceStatus,
  OpenBotClientComputerDisplay,
  OpenBotClientComputerPendingCommand,
  OpenBotClientComputerResult,
  OpenBotClientComputerSession,
  OpenBotClientComputerSnapshot,
} from "@t3tools/contracts";

export type ClientComputerPresenceInput = Parameters<ClientComputerHub["setPresence"]>[2];
export type ClientComputerAnswerInput = Parameters<ClientComputerHub["resolve"]>[2];
export type ClientComputerDeliver = Parameters<ClientComputerHub["subscribe"]>[0];

const DEFAULT_PRESENCE_TTL_MS = 75_000;
const DEFAULT_RECONNECT_WAIT_MS = 10_000;
const DEFAULT_COMMAND_WAIT_BASE_MS = 135_000;

function readImageDimensions(data: Buffer): { readonly width: number; readonly height: number } {
  // PNG: 8-byte signature + 4-byte length + "IHDR" + 4-byte width + 4-byte height
  if (
    data.length >= 24 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data.subarray(12, 16).toString("ascii") === "IHDR"
  ) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  // JPEG: SOI (0xFFD8) followed by segments until SOF0/SOF1/SOF2
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) break;
      const marker = data[offset + 1] ?? 0;
      if (marker === 0xd9 || marker === 0xda) break;
      const segLength = data.readUInt16BE(offset + 2);
      if (segLength < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return {
          height: data.readUInt16BE(offset + 5),
          width: data.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + segLength;
    }
  }
  // WebP: RIFF....WEBP (VP8X / VP8L / VP8 )
  if (
    data.length >= 30 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    const chunk = data.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X" && data.length >= 30) {
      const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
      const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
      return { width, height };
    }
    if (chunk === "VP8L" && data.length >= 25) {
      const bits = data.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 " && data.length >= 30) {
      return {
        width: data.readUInt16LE(26) & 0x3fff,
        height: data.readUInt16LE(28) & 0x3fff,
      };
    }
  }
  return { width: 0, height: 0 };
}

export interface BotClientComputerOptions {
  readonly timing?: ClientComputerHubTiming;
  readonly commandTimeoutMs?: number;
  readonly agentColor?: (agentId: string) => string | null;
  readonly remoteDriver?: RemoteComputerUseDriver;
}

interface TrackedDeviceSession {
  readonly memberId: string;
  readonly sessionId: string;
  computer: {
    readonly id: string;
    name: string;
    readonly platform: "darwin" | "win32" | "linux";
    readonly home: string;
    readonly shell: string;
    readonly access: "ask" | "full";
    readonly computerUse: boolean;
  };
  displays?: readonly OpenBotClientComputerDisplay[];
  capabilities?: readonly string[];
  status: OpenBotClientComputerDeviceStatus;
  readonly connectedAt: string;
  lastSeenAt: string;
}

interface TrackedRemoteSession {
  readonly tapId: string;
  readonly serverId: string;
  readonly serverName: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly agentColor: string | null;
  readonly computerId: string | null;
  readonly startedAt: string;
}

interface CompanionBridgeSession {
  readonly clientId: string;
  readonly memberId: string;
  readonly pendingQueue: OpenBotClientComputerPendingCommand[];
}

interface PendingCompanionRequest {
  readonly requestId: string;
  readonly clientId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly expiresAtMs: number;
}

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const defaultCommandWaitMs = (command: OpenBotClientComputerCommand): number =>
  DEFAULT_COMMAND_WAIT_BASE_MS +
  (command.kind === "run" ? command.timeoutMs : command.kind === "computer_use" ? 90_000 : 60_000);

const mapClientComputerFailure = (error: { readonly code: string; readonly message: string }) => {
  const fallback =
    error.message.trim() ||
    (error.code === "denied"
      ? "The user denied the client computer action."
      : error.code === "not-shared"
        ? "No shared client computer is connected for this request."
        : error.code === "not-found"
          ? "The requested target was not found on the client computer."
          : error.code === "timeout"
            ? "The client computer did not answer in time."
            : "The client computer action failed.");
  if (error.code === "not-found") return notFound(fallback);
  if (error.code === "denied" || error.code === "not-shared") return refused(fallback);
  return failed(fallback);
};

export const makeBotClientComputer = Effect.fn("OpenBot.clientComputer")(function* (
  changed: () => void,
  options?: BotClientComputerOptions,
) {
  const clock = yield* Clock.Clock;
  const lock = Semaphore.makeUnsafe(1);
  const resolvedTiming: ClientComputerHubTiming | undefined =
    options?.timing ??
    (options?.commandTimeoutMs !== undefined
      ? {
          presenceMs: DEFAULT_PRESENCE_TTL_MS,
          reconnectMs: DEFAULT_RECONNECT_WAIT_MS,
          waitMs: () => options.commandTimeoutMs!,
        }
      : undefined);
  const effectiveWaitMs = (command: OpenBotClientComputerCommand): number =>
    resolvedTiming ? resolvedTiming.waitMs(command) : defaultCommandWaitMs(command);

  const hub = new ClientComputerHub(resolvedTiming, options?.agentColor);

  const devicesBySession = new Map<string, TrackedDeviceSession>();
  const remoteSessions = new Map<string, TrackedRemoteSession>();
  const companionSessions = new Map<string, CompanionBridgeSession>();
  const pendingRequests = new Map<string, PendingCompanionRequest>();
  const activeHubRemoteSessions = new Map<
    string,
    { readonly serverId: string; readonly agentId: string }
  >();
  const stoppedHubRemoteSessions = new Map<string, string>();
  const hasExternalRemoteDriver = options?.remoteDriver !== undefined;

  const pruneExpiredPending = (nowMs: number) => {
    for (const [requestId, pending] of pendingRequests) {
      if (pending.expiresAtMs <= nowMs) {
        pendingRequests.delete(requestId);
        const companion = companionSessions.get(pending.clientId);
        if (companion) {
          const idx = companion.pendingQueue.findIndex((item) => item.requestId === requestId);
          if (idx >= 0) companion.pendingQueue.splice(idx, 1);
        }
      }
    }
  };

  const cleanupSessionBridge = (sessionId: string) => {
    companionSessions.delete(sessionId);
    for (const [requestId, pending] of pendingRequests) {
      if (pending.sessionId === sessionId) {
        pendingRequests.delete(requestId);
      }
    }
  };

  const findComputerUseDevice = (computerId?: string | null): TrackedDeviceSession | null => {
    for (const entry of devicesBySession.values()) {
      if (!hub.shares(entry.sessionId)) continue;
      if (entry.status !== "connected" || !entry.computer.computerUse) continue;
      if (computerId !== undefined && computerId !== null && entry.computer.id !== computerId) {
        continue;
      }
      return entry;
    }
    return null;
  };

  const hubBackedRemoteDriver: RemoteComputerUseDriver = {
    listAddress: () => {
      const target = findComputerUseDevice();
      return target ? `client-computer-hub://${target.computer.id}` : null;
    },
    addressFor: () => {
      const target = findComputerUseDevice();
      return target ? `client-computer-hub://${target.computer.id}` : null;
    },
    turnStarted: () => {},
    turnEnded: (tapId) => {
      activeHubRemoteSessions.delete(tapId);
    },
    stopAgent: (tapId) =>
      Effect.sync(() => {
        activeHubRemoteSessions.delete(tapId);
      }),
    encodeImage: (data) => {
      const dims = readImageDimensions(data);
      return {
        base64: data.toString("base64"),
        width: dims.width,
        height: dims.height,
        sourceWidth: dims.width,
        sourceHeight: dims.height,
      };
    },
  };

  const remote = new RemoteComputerUse(options?.remoteDriver ?? hubBackedRemoteDriver);

  const pruneExpiredSessions = () => {
    for (const sessionId of devicesBySession.keys()) {
      if (!hub.shares(sessionId)) {
        devicesBySession.delete(sessionId);
        cleanupSessionBridge(sessionId);
      }
    }
    for (const [tapId, entry] of remoteSessions) {
      const liveExternal =
        remote.label(tapId) !== null || remote.stopped(entry.serverId, entry.agentId);
      const liveHub = activeHubRemoteSessions.has(tapId) || stoppedHubRemoteSessions.has(tapId);
      if (!liveExternal && !liveHub) {
        remoteSessions.delete(tapId);
      }
    }
    pruneExpiredPending(clock.currentTimeMillisUnsafe());
  };

  const unsubscribeCompanionBridge = hub.subscribe((memberId, sessionId, event) => {
    const companion = companionSessions.get(sessionId);
    if (!companion || companion.memberId !== memberId) return false;
    if ("cancel" in event) {
      pendingRequests.delete(event.id);
      const idx = companion.pendingQueue.findIndex((item) => item.requestId === event.id);
      if (idx >= 0) companion.pendingQueue.splice(idx, 1);
      return true;
    }
    const nowMs = clock.currentTimeMillisUnsafe();
    companion.pendingQueue.push({
      requestId: event.id,
      clientId: companion.clientId,
      memberId,
      agentId: event.agentId,
      agentName: event.agentName,
      agentColor: event.agentColor,
      command: event.command,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
    });
    pendingRequests.set(event.id, {
      requestId: event.id,
      clientId: companion.clientId,
      memberId,
      sessionId,
      expiresAtMs: nowMs + effectiveWaitMs(event.command),
    });
    return true;
  });

  const unsubscribeRemote = remote.onChanged(() => {
    pruneExpiredSessions();
    changed();
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeCompanionBridge();
      unsubscribeRemote();
      hub.dispose();
      remote.dispose();
      devicesBySession.clear();
      remoteSessions.clear();
      companionSessions.clear();
      pendingRequests.clear();
      activeHubRemoteSessions.clear();
      stoppedHubRemoteSessions.clear();
    }),
  );

  const snapshot = (memberId?: string): OpenBotClientComputerSnapshot => {
    pruneExpiredSessions();
    const devices: OpenBotClientComputerDevice[] = [];
    for (const entry of devicesBySession.values()) {
      if (memberId !== undefined && entry.memberId !== memberId) continue;
      devices.push({
        id: entry.computer.id,
        name: entry.computer.name,
        platform: entry.computer.platform,
        home: entry.computer.home,
        shell: entry.computer.shell,
        access: entry.computer.access,
        computerUse: entry.computer.computerUse,
        memberId: entry.memberId,
        sessionId: entry.sessionId,
        status: entry.status,
        connectedAt: entry.connectedAt,
        lastSeenAt: entry.lastSeenAt,
        ...(entry.displays !== undefined ? { displays: [...entry.displays] } : {}),
        ...(entry.capabilities !== undefined ? { capabilities: [...entry.capabilities] } : {}),
      });
    }

    const sessions: OpenBotClientComputerSession[] = [];
    for (const entry of remoteSessions.values()) {
      const liveLabel = remote.label(entry.tapId);
      const isHubActive = activeHubRemoteSessions.has(entry.tapId);
      const isStopped =
        remote.stopped(entry.serverId, entry.agentId) || stoppedHubRemoteSessions.has(entry.tapId);
      sessions.push({
        tapId: entry.tapId,
        serverId: entry.serverId,
        serverName: entry.serverName,
        agentId: entry.agentId,
        agentName: liveLabel?.name ?? entry.agentName,
        agentColor: liveLabel?.color ?? entry.agentColor,
        computerId: entry.computerId,
        active: liveLabel !== null || isHubActive,
        stopped: isStopped,
        startedAt: entry.startedAt,
      });
    }

    return {
      devices,
      sessions,
      remoteComputerUseAvailable: remote.available(),
      remoteComputerUseActive: remote.active() || activeHubRemoteSessions.size > 0,
    };
  };

  const setPresence = Effect.fn("OpenBot.clientComputerSetPresence")(function* (
    memberId: string,
    sessionId: string,
    presence: ClientComputerPresenceInput,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    hub.setPresence(memberId, sessionId, presence);
    if (!presence.sharing || !hub.shares(sessionId)) {
      devicesBySession.delete(sessionId);
      cleanupSessionBridge(sessionId);
    } else {
      const existing = devicesBySession.get(sessionId);
      devicesBySession.set(sessionId, {
        memberId,
        sessionId,
        computer: {
          id: presence.computer.id,
          name: presence.computer.name,
          platform: presence.computer.platform,
          home: presence.computer.home,
          shell: presence.computer.shell,
          access: presence.computer.access,
          computerUse: presence.computer.computerUse === true,
        },
        ...(existing?.displays !== undefined ? { displays: existing.displays } : {}),
        ...(existing?.capabilities !== undefined ? { capabilities: existing.capabilities } : {}),
        status: "connected",
        connectedAt: existing?.connectedAt ?? nowIso,
        lastSeenAt: nowIso,
      });
    }
    changed();
    return snapshot();
  });

  const connectionLost = (sessionId: string): void => {
    hub.connectionLost(sessionId);
    const existing = devicesBySession.get(sessionId);
    if (existing && hub.shares(sessionId)) {
      existing.status = "reconnecting";
      changed();
    }
  };

  const connectionBack = Effect.fn("OpenBot.clientComputerConnectionBack")(function* (
    memberId: string,
    sessionId: string,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    hub.connectionBack(memberId, sessionId);
    const existing = devicesBySession.get(sessionId);
    if (existing && existing.memberId === memberId && hub.shares(sessionId)) {
      existing.status = "connected";
      existing.lastSeenAt = nowIso;
      changed();
    }
  });

  const sessionEnded = (sessionId: string): boolean => {
    const existed =
      devicesBySession.delete(sessionId) ||
      companionSessions.has(sessionId) ||
      hub.shares(sessionId);
    cleanupSessionBridge(sessionId);
    hub.sessionEnded(sessionId);
    if (existed) changed();
    return existed;
  };

  const resolveAnswer = (
    memberId: string,
    sessionId: string,
    answer: ClientComputerAnswerInput,
  ): boolean => {
    pendingRequests.delete(answer.id);
    const companion = companionSessions.get(sessionId);
    if (companion) {
      const idx = companion.pendingQueue.findIndex((item) => item.requestId === answer.id);
      if (idx >= 0) companion.pendingQueue.splice(idx, 1);
    }
    return hub.resolve(memberId, sessionId, answer);
  };

  const subscribe = (deliver: ClientComputerDeliver): (() => void) => hub.subscribe(deliver);

  const clientComputer: ClientComputer = {
    computers: (memberId) => hub.computers(memberId),
    call: (memberId, computerId, agent, command) =>
      hub.call(memberId, computerId, agent, command).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (command.kind === "rename") {
              for (const entry of devicesBySession.values()) {
                if (entry.memberId === memberId && entry.computer.id === computerId) {
                  entry.computer.name = command.name;
                }
              }
              changed();
            }
          }),
        ),
      ),
  };

  const remoteTools = Effect.fn("OpenBot.clientComputerRemoteTools")(function* (
    tool: string | null,
  ): Effect.fn.Return<OpenBotClientComputerCommandResult, OpenBotChannelError> {
    if (hasExternalRemoteDriver) {
      return yield* remote.tools(tool).pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
    }
    pruneExpiredSessions();
    const target = findComputerUseDevice();
    if (target === null) {
      return yield* mapClientComputerFailure({
        code: "not-shared",
        message: "Computer Use is not ready on this computer.",
      });
    }
    return yield* clientComputer
      .call(
        target.memberId,
        target.computer.id,
        { id: "remote-computer-use", name: "Computer Use" },
        { kind: "computer_tools", tool },
      )
      .pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
  });

  const remoteCall = Effect.fn("OpenBot.clientComputerRemoteCall")(function* (
    agent: RemoteComputerUseAgent,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    computerId?: string | null,
  ): Effect.fn.Return<OpenBotClientComputerCommandResult, OpenBotChannelError> {
    const tapId = remoteComputerUseId(agent.serverId, agent.agentId);
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const approvalDeadline = DateTime.toEpochMillis(now) + 120_000;
    if (hasExternalRemoteDriver) {
      const refusedError = remote.refusal(agent, tool);
      if (refusedError !== null) {
        return yield* mapClientComputerFailure(refusedError);
      }
      if (!remoteSessions.has(tapId)) {
        remoteSessions.set(tapId, {
          tapId,
          serverId: agent.serverId,
          serverName: agent.serverName,
          agentId: agent.agentId,
          agentName: agent.agentName,
          agentColor: agent.agentColor,
          computerId: computerId ?? null,
          startedAt: nowIso,
        });
        changed();
      }
      return yield* remote.call(agent, tool, args, approvalDeadline).pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
    }

    pruneExpiredSessions();
    const target = findComputerUseDevice(computerId);
    if (target === null) {
      return yield* mapClientComputerFailure({
        code: "not-shared",
        message: "Computer Use is not ready on this computer.",
      });
    }
    stoppedHubRemoteSessions.delete(tapId);
    activeHubRemoteSessions.set(tapId, { serverId: agent.serverId, agentId: agent.agentId });
    remoteSessions.set(tapId, {
      tapId,
      serverId: agent.serverId,
      serverName: agent.serverName,
      agentId: agent.agentId,
      agentName: agent.agentName,
      agentColor: agent.agentColor,
      computerId: target.computer.id,
      startedAt: remoteSessions.get(tapId)?.startedAt ?? nowIso,
    });
    changed();
    return yield* clientComputer
      .call(
        target.memberId,
        target.computer.id,
        { id: agent.agentId, name: agent.agentName },
        { kind: "computer_use", tool, arguments: { ...args } },
      )
      .pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
  });

  const stopSessionInternal = Effect.fn("OpenBot.clientComputerStopSession")(function* (input: {
    readonly tapId?: string;
    readonly serverId?: string;
    readonly agentId?: string;
  }) {
    if (input.tapId !== undefined) {
      const stoppedExternal = yield* remote.stop(input.tapId);
      const hubSession = activeHubRemoteSessions.get(input.tapId);
      const stoppedHub = activeHubRemoteSessions.delete(input.tapId);
      if (hubSession) {
        stoppedHubRemoteSessions.set(input.tapId, hubSession.serverId);
      }
      const removed = remoteSessions.delete(input.tapId);
      if (stoppedExternal || stoppedHub || removed) changed();
      return stoppedExternal || stoppedHub || removed;
    }
    if (input.serverId !== undefined && input.agentId !== undefined) {
      const tapId = remoteComputerUseId(input.serverId, input.agentId);
      const stoppedExternal = yield* remote.stop(tapId);
      const stoppedHub = activeHubRemoteSessions.delete(tapId);
      if (stoppedHub) {
        stoppedHubRemoteSessions.set(tapId, input.serverId);
      }
      const removed = remoteSessions.delete(tapId);
      if (stoppedExternal || stoppedHub || removed) changed();
      return stoppedExternal || stoppedHub || removed;
    }
    if (input.serverId !== undefined) {
      let matched = false;
      for (const [tapId, entry] of remoteSessions) {
        if (entry.serverId === input.serverId) {
          remoteSessions.delete(tapId);
          matched = true;
        }
      }
      for (const [tapId, entry] of activeHubRemoteSessions) {
        if (entry.serverId === input.serverId) {
          activeHubRemoteSessions.delete(tapId);
          matched = true;
        }
      }
      for (const [tapId, owner] of stoppedHubRemoteSessions) {
        if (owner === input.serverId) {
          stoppedHubRemoteSessions.delete(tapId);
        }
      }
      remote.endServer(input.serverId);
      if (matched) changed();
      return matched;
    }
    const hadAny = remote.active() || activeHubRemoteSessions.size > 0 || remoteSessions.size > 0;
    remote.endAll();
    activeHubRemoteSessions.clear();
    stoppedHubRemoteSessions.clear();
    remoteSessions.clear();
    if (hadAny) changed();
    return hadAny;
  });

  const stopSession = (input: {
    readonly tapId?: string;
    readonly serverId?: string;
    readonly agentId?: string;
  }) => lock.withPermit(stopSessionInternal(input));

  const endRemoteServer = (serverId: string): void => {
    for (const [tapId, entry] of remoteSessions) {
      if (entry.serverId === serverId) remoteSessions.delete(tapId);
    }
    for (const [tapId, entry] of activeHubRemoteSessions) {
      if (entry.serverId === serverId) activeHubRemoteSessions.delete(tapId);
    }
    for (const [tapId, owner] of stoppedHubRemoteSessions) {
      if (owner === serverId) stoppedHubRemoteSessions.delete(tapId);
    }
    remote.endServer(serverId);
    changed();
  };

  const endAllRemoteSessions = (): void => {
    remoteSessions.clear();
    activeHubRemoteSessions.clear();
    stoppedHubRemoteSessions.clear();
    remote.endAll();
    changed();
  };

  const requestActionInternal = Effect.fn("OpenBot.clientComputerRequestAction")(function* (input: {
    readonly memberId: string;
    readonly computerId: string;
    readonly agentId: string;
    readonly agentName: string;
    readonly command: OpenBotClientComputerCommand;
  }): Effect.fn.Return<OpenBotClientComputerCommandResult, OpenBotChannelError> {
    return yield* clientComputer
      .call(
        input.memberId,
        input.computerId,
        { id: input.agentId, name: input.agentName },
        input.command,
      )
      .pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
  });

  const action = Effect.fn("OpenBot.clientComputerAction")(function* (
    input: OpenBotClientComputerAction,
  ): Effect.fn.Return<OpenBotClientComputerResult, OpenBotChannelError> {
    switch (input._tag) {
      case "list": {
        return { _tag: "snapshot" as const, snapshot: snapshot(input.memberId) };
      }
      case "registerPresence": {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const clientId = input.clientId.trim();
            const deviceName = input.deviceName.trim();
            if (!clientId) {
              return yield* refused("clientId is required to register presence.");
            }
            if (!deviceName) {
              return yield* refused("deviceName is required to register presence.");
            }
            const memberId = input.memberId?.trim() || OPENBOT_LOCAL_MEMBER_ID;
            const computerUse = input.computerUseEnabled ?? true;
            const defaultShell = input.platform === "win32" ? "powershell.exe" : "/bin/sh";
            const existingBridge = companionSessions.get(clientId);
            if (!existingBridge || existingBridge.memberId !== memberId) {
              cleanupSessionBridge(clientId);
              companionSessions.set(clientId, {
                clientId,
                memberId,
                pendingQueue: [],
              });
            }
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            hub.setPresence(memberId, clientId, {
              sharing: true,
              computer: {
                id: clientId,
                name: deviceName,
                platform: input.platform,
                home: input.home ?? "~",
                shell: input.shell ?? defaultShell,
                access: input.access ?? "full",
                ...(computerUse ? { computerUse: true as const } : {}),
              },
            });
            const existingDevice = devicesBySession.get(clientId);
            devicesBySession.set(clientId, {
              memberId,
              sessionId: clientId,
              computer: {
                id: clientId,
                name: deviceName,
                platform: input.platform,
                home: input.home ?? "~",
                shell: input.shell ?? defaultShell,
                access: input.access ?? "full",
                computerUse,
              },
              ...(input.displays !== undefined
                ? { displays: [...input.displays] }
                : existingDevice?.displays !== undefined
                  ? { displays: existingDevice.displays }
                  : {}),
              ...(input.capabilities !== undefined
                ? { capabilities: [...input.capabilities] }
                : existingDevice?.capabilities !== undefined
                  ? { capabilities: existingDevice.capabilities }
                  : {}),
              status: "connected",
              connectedAt: existingDevice?.connectedAt ?? nowIso,
              lastSeenAt: nowIso,
            });
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }),
        );
      }
      case "unregisterPresence": {
        return yield* lock.withPermit(
          Effect.sync(() => {
            const clientId = input.clientId.trim();
            const existing = devicesBySession.get(clientId);
            if (
              existing !== undefined &&
              input.memberId !== undefined &&
              existing.memberId !== input.memberId
            ) {
              return { _tag: "snapshot" as const, snapshot: snapshot() };
            }
            sessionEnded(clientId);
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }),
        );
      }
      case "pollPendingCommands": {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            pruneExpiredSessions();
            const clientId = input.clientId.trim();
            const companion = companionSessions.get(clientId);
            if (
              !companion ||
              (input.memberId !== undefined && companion.memberId !== input.memberId)
            ) {
              return {
                _tag: "pendingCommands" as const,
                commands: [],
                snapshot: snapshot(),
              };
            }
            const device = devicesBySession.get(clientId);
            if (device && hub.shares(clientId)) {
              const nowIso = DateTime.formatIso(yield* DateTime.now);
              hub.setPresence(device.memberId, clientId, {
                sharing: true,
                computer: {
                  id: device.computer.id,
                  name: device.computer.name,
                  platform: device.computer.platform,
                  home: device.computer.home,
                  shell: device.computer.shell,
                  access: device.computer.access,
                  ...(device.computer.computerUse ? { computerUse: true as const } : {}),
                },
              });
              device.lastSeenAt = nowIso;
              device.status = "connected";
            }
            const commands = companion.pendingQueue.splice(0, companion.pendingQueue.length);
            return {
              _tag: "pendingCommands" as const,
              commands,
              snapshot: snapshot(),
            };
          }),
        );
      }
      case "submitCommandResult": {
        return yield* lock.withPermit(
          Effect.sync(() => {
            pruneExpiredSessions();
            const pending = pendingRequests.get(input.requestId);
            if (
              !pending ||
              (input.clientId !== undefined && pending.clientId !== input.clientId) ||
              (input.memberId !== undefined && pending.memberId !== input.memberId)
            ) {
              return {
                _tag: "commandResultAccepted" as const,
                accepted: false,
                snapshot: snapshot(),
              };
            }
            pendingRequests.delete(input.requestId);
            const companion = companionSessions.get(pending.clientId);
            if (companion) {
              const idx = companion.pendingQueue.findIndex(
                (item) => item.requestId === input.requestId,
              );
              if (idx >= 0) companion.pendingQueue.splice(idx, 1);
            }
            const hasError =
              input.error !== undefined && input.error !== null && input.error.length > 0;
            const answer: ClientComputerAnswerInput =
              hasError || input.result === undefined || input.result === null
                ? {
                    id: input.requestId,
                    ok: false,
                    error: input.error ?? "Command failed on client computer.",
                    code: input.errorCode ?? "failed",
                  }
                : {
                    id: input.requestId,
                    ok: true,
                    result: {
                      text: input.result.text,
                      image: input.result.image,
                    },
                  };
            const accepted = hub.resolve(pending.memberId, pending.sessionId, answer);
            return {
              _tag: "commandResultAccepted" as const,
              accepted,
              snapshot: snapshot(),
            };
          }),
        );
      }
      case "disconnectDevice": {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            pruneExpiredSessions();
            const targets: string[] = [];
            if (input.sessionId !== undefined) {
              if (devicesBySession.has(input.sessionId) || hub.shares(input.sessionId)) {
                targets.push(input.sessionId);
              }
            } else if (input.computerId !== undefined) {
              for (const entry of devicesBySession.values()) {
                if (
                  entry.computer.id === input.computerId &&
                  (input.memberId === undefined || entry.memberId === input.memberId)
                ) {
                  targets.push(entry.sessionId);
                }
              }
            } else {
              return yield* refused("Provide either sessionId or computerId to disconnect.");
            }
            if (targets.length === 0) {
              return yield* notFound("No matching connected client computer session was found.");
            }
            for (const sessionId of targets) {
              devicesBySession.delete(sessionId);
              cleanupSessionBridge(sessionId);
              hub.sessionEnded(sessionId);
            }
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }),
        );
      }
      case "stopSession": {
        const stopped = yield* stopSession({
          ...(input.tapId !== undefined ? { tapId: input.tapId } : {}),
          ...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
          ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        });
        return { _tag: "stopped" as const, stopped, snapshot: snapshot() };
      }
      case "requestAction": {
        const result = yield* requestActionInternal({
          memberId: input.memberId ?? OPENBOT_LOCAL_MEMBER_ID,
          computerId: input.computerId,
          agentId: input.agentId,
          agentName: input.agentName,
          command: input.command,
        });
        return { _tag: "actionResult" as const, result, snapshot: snapshot() };
      }
    }
  });

  return {
    snapshot,
    action,
    clientComputer,
    hub,
    remote,
    setPresence,
    connectionLost,
    connectionBack,
    sessionEnded,
    resolveAnswer,
    subscribe,
    remoteTools,
    remoteCall,
    stopSession,
    endRemoteServer,
    endAllRemoteSessions,
  };
});
