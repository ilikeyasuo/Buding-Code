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
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type {
  OpenBotClientComputerAction,
  OpenBotClientComputerCommand,
  OpenBotClientComputerCommandResult,
  OpenBotClientComputerDevice,
  OpenBotClientComputerDeviceStatus,
  OpenBotClientComputerResult,
  OpenBotClientComputerSession,
  OpenBotClientComputerSnapshot,
} from "@t3tools/contracts";

export type ClientComputerPresenceInput = Parameters<ClientComputerHub["setPresence"]>[2];
export type ClientComputerAnswerInput = Parameters<ClientComputerHub["resolve"]>[2];
export type ClientComputerDeliver = Parameters<ClientComputerHub["subscribe"]>[0];

export interface BotClientComputerOptions {
  readonly timing?: ClientComputerHubTiming;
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

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const defaultRemoteDriver: RemoteComputerUseDriver = {
  listAddress: () => null,
  addressFor: () => null,
  turnStarted: () => {},
  turnEnded: () => {},
  stopAgent: () => Effect.void,
  encodeImage: () => null,
};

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
  const lock = Semaphore.makeUnsafe(1);
  const hub = new ClientComputerHub(options?.timing, options?.agentColor);
  const remote = new RemoteComputerUse(options?.remoteDriver ?? defaultRemoteDriver);

  const devicesBySession = new Map<string, TrackedDeviceSession>();
  const remoteSessions = new Map<string, TrackedRemoteSession>();

  const pruneExpiredSessions = () => {
    for (const sessionId of devicesBySession.keys()) {
      if (!hub.shares(sessionId)) {
        devicesBySession.delete(sessionId);
      }
    }
    for (const [tapId, entry] of remoteSessions) {
      if (remote.label(tapId) === null && !remote.stopped(entry.serverId, entry.agentId)) {
        remoteSessions.delete(tapId);
      }
    }
  };

  const unsubscribeRemote = remote.onChanged(() => {
    pruneExpiredSessions();
    changed();
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeRemote();
      hub.dispose();
      remote.dispose();
      devicesBySession.clear();
      remoteSessions.clear();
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
      });
    }

    const sessions: OpenBotClientComputerSession[] = [];
    for (const entry of remoteSessions.values()) {
      const liveLabel = remote.label(entry.tapId);
      const isStopped = remote.stopped(entry.serverId, entry.agentId);
      sessions.push({
        tapId: entry.tapId,
        serverId: entry.serverId,
        serverName: entry.serverName,
        agentId: entry.agentId,
        agentName: liveLabel?.name ?? entry.agentName,
        agentColor: liveLabel?.color ?? entry.agentColor,
        computerId: entry.computerId,
        active: liveLabel !== null,
        stopped: isStopped,
        startedAt: entry.startedAt,
      });
    }

    return {
      devices,
      sessions,
      remoteComputerUseAvailable: remote.available(),
      remoteComputerUseActive: remote.active(),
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
    const existed = devicesBySession.delete(sessionId) || hub.shares(sessionId);
    hub.sessionEnded(sessionId);
    if (existed) changed();
    return existed;
  };

  const resolveAnswer = (
    memberId: string,
    sessionId: string,
    answer: ClientComputerAnswerInput,
  ): boolean => hub.resolve(memberId, sessionId, answer);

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
    return yield* remote.tools(tool).pipe(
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
    const nowIso = DateTime.formatIso(yield* DateTime.now);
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
    return yield* remote.call(agent, tool, args).pipe(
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
      const stopped = yield* remote.stop(input.tapId);
      const removed = remoteSessions.delete(input.tapId);
      if (stopped || removed) changed();
      return stopped || removed;
    }
    if (input.serverId !== undefined && input.agentId !== undefined) {
      const tapId = remoteComputerUseId(input.serverId, input.agentId);
      const stopped = yield* remote.stop(tapId);
      const removed = remoteSessions.delete(tapId);
      if (stopped || removed) changed();
      return stopped || removed;
    }
    if (input.serverId !== undefined) {
      let matched = false;
      for (const [tapId, entry] of remoteSessions) {
        if (entry.serverId === input.serverId) {
          remoteSessions.delete(tapId);
          matched = true;
        }
      }
      remote.endServer(input.serverId);
      if (matched) changed();
      return matched;
    }
    const hadAny = remote.active() || remoteSessions.size > 0;
    remote.endAll();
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
    remote.endServer(serverId);
    changed();
  };

  const endAllRemoteSessions = (): void => {
    remoteSessions.clear();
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
