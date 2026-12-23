import {
  CLIENT_COMPUTER_LIMITS,
  clientComputerName,
  clientComputerNeedsComputerUse,
  clientComputerWaitMs,
  decodeClientComputerCommand,
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotChannelError,
  type OpenBotClientComputerAction,
  type OpenBotClientComputerCommand,
  type OpenBotClientComputerCommandResult,
  type OpenBotClientComputerDevice,
  type OpenBotClientComputerDeviceStatus,
  type OpenBotClientComputerDisplay,
  type OpenBotClientComputerPendingCommand,
  type OpenBotClientComputerResult,
  type OpenBotClientComputerSession,
  type OpenBotClientComputerSnapshot,
} from "@t3tools/contracts";
import { redactRoutineError, redactSecrets } from "@t3tools/openbot-vendor";
import {
  ClientComputerHub,
  RemoteComputerUse,
  remoteComputerUseId,
  type ClientComputer,
  type ClientComputerHubTiming,
  type ComputerUseImage,
  type RemoteComputerUseAgent,
  type RemoteComputerUseDriver,
} from "@t3tools/openbot-vendor/client-computer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { createRemoteComputerUseImageEncoder } from "./BotComputerUse.ts";

export type ClientComputerPresenceInput = Parameters<ClientComputerHub["setPresence"]>[2];
export type ClientComputerAnswerInput = Parameters<ClientComputerHub["resolve"]>[2];
export type ClientComputerDeliver = Parameters<ClientComputerHub["subscribe"]>[0];
export type ClientComputerInfo = ReturnType<ClientComputerHub["computers"]>[number];

export interface ClientComputerViewer {
  readonly memberId: string;
  readonly admin: boolean;
}

export const DEFAULT_CLIENT_COMPUTER_RUN_TIMEOUT_MS = CLIENT_COMPUTER_LIMITS.runDefaultMs;
export const MIN_CLIENT_COMPUTER_RUN_TIMEOUT_MS = CLIENT_COMPUTER_LIMITS.runMinMs;
export const MAX_CLIENT_COMPUTER_RUN_TIMEOUT_MS = CLIENT_COMPUTER_LIMITS.runMaxMs;
export const APPROVAL_TEXT_LIMIT = 1_500;
const DEFAULT_PRESENCE_TTL_MS = 75_000;
const DEFAULT_RECONNECT_WAIT_MS = 10_000;
const DEFAULT_REMOTE_SESSION_IDLE_MS = 300_000;
const REMOTE_SCREENSHOT_SIDE = 1568;
const SCREENSHOT_TOOLS = new Set(["get_window_state"]);
const SCREENSHOT_SIZE_ARGUMENTS = ["max_image_dimension", "max_dimension"];

export const REMOTE_HIDDEN_TOOLS: ReadonlySet<string> = new Set([
  "move_cursor",
  "set_agent_cursor_enabled",
  "set_agent_cursor_motion",
  "set_agent_cursor_theme",
  "set_agent_cursor_badge",
  "get_agent_cursor_state",
  "install_extension",
  "parse_visual_regions",
  "set_config",
  "get_config",
  "check_for_update",
  "install_ffmpeg",
  "start_recording",
  "stop_recording",
  "replay_trajectory",
  "start_session",
  "end_session",
  "agent_display",
]);

export const HIDDEN_FROM_APPROVAL = `The person must approve each action, and the approval request shows at most ${APPROVAL_TEXT_LIMIT} characters of a command, target, folder, path or written text, with no invisible control or format characters and no line breaks in a folder or path. Write a long text in parts with write_file and append: true, put a long command in a script file that way, then run the script.`;
export const COMPUTER_USE_HIDDEN_FROM_APPROVAL = `The person must approve each Computer Use action, and the approval request shows at most ${APPROVAL_TEXT_LIMIT} characters of its arguments, with no invisible control or format characters. Type a long text in parts with several type_text calls.`;

const NOT_SHARED =
  "The person who sent this message does not share a computer with this server now. Tell the person to open OpenBot on their computer and turn on Server Settings > General > Share this computer with agents. Do not try another way to reach their computer.";

const PLATFORM_NAMES = { darwin: "macOS", win32: "Windows", linux: "Linux" } as const;
const USER_COMPUTER_TOOL = "user_computer";
const COMPUTER_USE_NOTE = `A computer marked Computer Use also lets you control its apps with the mouse and keyboard through two more ${USER_COMPUTER_TOOL} actions (they are not separate tools): first action computer_tools once, for the Computer Use tool names; then action computer_use with tool (one of those names) and arguments (an object), such as get_window_state before click or type_text. For their signed-in Chrome, use get_guide topic browser and get_browser_state on that computer. Use browser_prepare with existing_profile only on request. Only the person can enable access in Settings > Computer Use there. The person sees your cursor and glow on their screen and can stop you.`;

export function clampRunTimeoutMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_CLIENT_COMPUTER_RUN_TIMEOUT_MS;
  }
  return Math.min(
    MAX_CLIENT_COMPUTER_RUN_TIMEOUT_MS,
    Math.max(MIN_CLIENT_COMPUTER_RUN_TIMEOUT_MS, Math.round(value)),
  );
}

export function formatRunTimeoutText(timeoutMs: number, partialOutput?: string | null): string {
  const status = `The command did not finish in ${Math.round(timeoutMs / 1000)} seconds and was stopped.`;
  const body = partialOutput?.trim() ? partialOutput : "(no output)";
  return `${status}\n${body}`;
}

function approvalText(command: OpenBotClientComputerCommand): string {
  if (command.kind === "run") return command.command;
  if (command.kind === "write_file") return command.text;
  if (command.kind === "computer_use") return JSON.stringify(command.arguments);
  return command.kind === "open" ? command.target : "";
}

function approvalPath(command: OpenBotClientComputerCommand): string {
  if (command.kind === "run") return command.cwd ?? "";
  return "path" in command ? command.path : "";
}

export function hiddenFromApproval(command: OpenBotClientComputerCommand): boolean {
  const text = approvalText(command);
  const place = approvalPath(command);
  if (text.length > APPROVAL_TEXT_LIMIT || /[^\P{Cc}\t\n\r]|\p{Cf}/u.test(text)) return true;
  return place.length > APPROVAL_TEXT_LIMIT || /[\p{Cc}\p{Cf}]/u.test(place);
}

export function computerRequester(requesters: readonly string[]): string | null {
  return requesters.length === 1 ? (requesters[0] ?? null) : null;
}

export function sameComputerName(left: string, right: string): boolean {
  const normal = (value: string) => value.replace(/\s+/gu, " ").trim().toLowerCase();
  return normal(left) === normal(right);
}

function computerNames(computers: readonly { readonly name: string }[]): string {
  return computers.map((computer) => `"${computer.name}"`).join(", ");
}

export function resolveClientComputerDevice<
  T extends { readonly id: string; readonly name: string },
>(
  computers: readonly T[],
  machine?: string | null,
): { readonly ok: true; readonly computer: T } | { readonly ok: false; readonly message: string } {
  if (computers.length === 0) {
    return { ok: false, message: NOT_SHARED };
  }
  const wanted = typeof machine === "string" ? machine.trim() : "";
  if (!wanted) {
    const [only] = computers;
    if (only && computers.length === 1) return { ok: true, computer: only };
    return {
      ok: false,
      message: `The person shares ${computers.length} computers: ${computerNames(computers)}. Give machine: the name of the computer to use.`,
    };
  }
  const exact = computers.filter((computer) => computer.id === wanted);
  const named = exact.length
    ? exact
    : computers.filter((computer) => sameComputerName(computer.name, wanted));
  const [match] = named;
  if (match && named.length === 1) return { ok: true, computer: match };
  if (named.length > 1) {
    return {
      ok: false,
      message: `More than one shared computer has the name "${wanted}". Give machine as one of these ids: ${named.map((computer) => computer.id).join(", ")}.`,
    };
  }
  return {
    ok: false,
    message: `No shared computer has the name "${wanted}". The shared computers are ${computerNames(computers)}.`,
  };
}

export function checkClientComputerRename(
  computers: readonly { readonly id: string; readonly name: string }[],
  target: { readonly id: string; readonly name: string },
  name: string,
):
  | { readonly kind: "ok" }
  | { readonly kind: "noop"; readonly result: OpenBotClientComputerCommandResult }
  | { readonly kind: "conflict"; readonly message: string } {
  if (target.name === name) {
    return {
      kind: "noop",
      result: { text: `The computer already has the name "${name}".`, image: null },
    };
  }
  const taken = computers.find(
    (computer) => computer.id !== target.id && sameComputerName(computer.name, name),
  );
  if (taken) {
    return {
      kind: "conflict",
      message: `Another shared computer already has the name "${taken.name}". Choose a different name.`,
    };
  }
  return { kind: "ok" };
}

function describedComputer(computer: ClientComputerInfo): string {
  const access = computer.access === "full" ? "full access" : "asks the person before each action";
  const computerUse = computer.computerUse ? ", Computer Use" : "";
  return `"${computer.name}" (${PLATFORM_NAMES[computer.platform]}, home folder ${computer.home}, shell ${computer.shell}, ${access}${computerUse})`;
}

export function userComputerTurnNote(computers: readonly ClientComputerInfo[]): string {
  if (computers.length === 0) return "";
  const list = computers.map(describedComputer).join("; ");
  const shared =
    computers.length === 1
      ? `The person who sent this message shares their own computer with you: ${list}.`
      : `The person who sent this message shares ${computers.length} of their own computers with you: ${list}. Give machine (the computer's name) in each call.`;
  return [
    shared,
    `To use it, call openbot.tool_call with tool "openbot.${USER_COMPUTER_TOOL}" and an action: run (a shell command), read_file, write_file, list_directory, open (a URL or a file in the person's apps), screenshot, list_machines, or rename_machine (with name) when the person asks to rename a computer.`,
    "Your own shell, files and browser are on the server, not on these computers. Use user_computer when the person asks about their computer, its files, apps or browser. A denied action is final.",
    ...(computers.some((computer) => computer.computerUse) ? [COMPUTER_USE_NOTE] : []),
  ].join(" ");
}

function withScreenshotSize(
  tool: string,
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!SCREENSHOT_TOOLS.has(tool) || SCREENSHOT_SIZE_ARGUMENTS.some((name) => name in args)) {
    return { ...args };
  }
  return { ...args, max_image_dimension: REMOTE_SCREENSHOT_SIDE };
}

function filterHiddenToolLines(text: string): string {
  const lines = text.split("\n");
  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    const colon = trimmed.indexOf(":");
    const toolName = (colon >= 0 ? trimmed.slice(0, colon) : trimmed).trim();
    return !REMOTE_HIDDEN_TOOLS.has(toolName);
  });
  return filtered.join("\n");
}

function computerUseMissing(computer: { readonly name: string }): string {
  return `Computer Use is not available on "${computer.name}". The person must update OpenBot on that computer and set up Computer Use there. You can still use the other actions.`;
}

export interface BotClientComputerOptions {
  readonly timing?: ClientComputerHubTiming;
  readonly commandTimeoutMs?: number;
  readonly remoteSessionIdleMs?: number;
  readonly agentColor?: (agentId: string) => string | null;
  readonly remoteDriver?: RemoteComputerUseDriver;
  readonly encodeImage?: (data: Buffer) => ComputerUseImage | null;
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
  readonly memberId?: string | null;
  readonly startedAt: string;
}

interface HubRemoteSession {
  agent: RemoteComputerUseAgent;
  computerId: string;
  readonly turn: Semaphore.Semaphore;
  inFlight: number;
  completedCalls: number;
  idle: Fiber.Fiber<void> | undefined;
  readonly startedAt: string;
}

interface CompanionBridgeSession {
  readonly clientId: string;
  readonly memberId: string;
  readonly pendingQueue: OpenBotClientComputerPendingCommand[];
  readonly runningCommands: Map<string, OpenBotClientComputerPendingCommand>;
  readonly pendingCancels: string[];
}

interface PendingCompanionRequest {
  readonly requestId: string;
  readonly clientId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly command: OpenBotClientComputerCommand;
  readonly expiresAtMs: number;
  polled: boolean;
}

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const mapClientComputerFailure = (error: { readonly code: string; readonly message: string }) => {
  const redacted = error.message.trim() ? redactRoutineError(error.message.trim()) : "";
  const fallback =
    redacted ||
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
  const platform = yield* HostProcess.Platform;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const lock = Semaphore.makeUnsafe(1);
  const remoteSessionIdleMs = Math.max(
    1,
    options?.remoteSessionIdleMs ?? DEFAULT_REMOTE_SESSION_IDLE_MS,
  );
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
    resolvedTiming ? resolvedTiming.waitMs(command) : clientComputerWaitMs(command);

  const hub = new ClientComputerHub(resolvedTiming, options?.agentColor);

  const devicesBySession = new Map<string, TrackedDeviceSession>();
  const remoteSessions = new Map<string, TrackedRemoteSession>();
  const companionSessions = new Map<string, CompanionBridgeSession>();
  const pendingRequests = new Map<string, PendingCompanionRequest>();
  const activeHubRemoteSessions = new Map<string, HubRemoteSession>();
  const stoppedHubRemoteSessions = new Map<string, string>();
  const alwaysApprovedByEnv = new Map<string, Set<string>>();
  const externalSubscribers = new Set<ClientComputerDeliver>();
  const hasExternalRemoteDriver = options?.remoteDriver !== undefined;
  const imageEncoder = options?.encodeImage ?? createRemoteComputerUseImageEncoder(platform);

  const clearHubIdle = (session: HubRemoteSession): void => {
    const idle = session.idle;
    if (idle !== undefined) {
      session.idle = undefined;
      runFork(Fiber.interrupt(idle));
    }
  };

  const endHubRemoteSession = (tapId: string): boolean => {
    const session = activeHubRemoteSessions.get(tapId);
    if (!session) return false;
    clearHubIdle(session);
    activeHubRemoteSessions.delete(tapId);
    if (!stoppedHubRemoteSessions.has(tapId)) {
      remoteSessions.delete(tapId);
    }
    changed();
    return true;
  };

  const endHubRemoteSessionsForComputer = (computerId: string): void => {
    let removedAny = false;
    for (const [tapId, session] of activeHubRemoteSessions) {
      if (session.computerId === computerId) {
        clearHubIdle(session);
        activeHubRemoteSessions.delete(tapId);
        if (!stoppedHubRemoteSessions.has(tapId)) {
          remoteSessions.delete(tapId);
        }
        removedAny = true;
      }
    }
    if (removedAny) changed();
  };

  const touchHubRemoteSession = (tapId: string, session: HubRemoteSession): void => {
    if (activeHubRemoteSessions.get(tapId) !== session) return;
    clearHubIdle(session);
    if (session.inFlight > 0) return;
    const fiber = runFork(
      Effect.sleep(remoteSessionIdleMs).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (activeHubRemoteSessions.get(tapId) === session && session.inFlight === 0) {
              session.idle = undefined;
              endHubRemoteSession(tapId);
            }
          }),
        ),
      ),
    );
    session.idle = fiber;
  };

  const pruneExpiredPending = (nowMs: number) => {
    for (const [requestId, pending] of pendingRequests) {
      if (pending.expiresAtMs <= nowMs) {
        pendingRequests.delete(requestId);
        const companion = companionSessions.get(pending.clientId);
        if (companion) {
          const idx = companion.pendingQueue.findIndex((item) => item.requestId === requestId);
          if (idx >= 0) companion.pendingQueue.splice(idx, 1);
          companion.runningCommands.delete(requestId);
        }
      }
    }
  };

  const cleanupSessionBridge = (sessionId: string) => {
    const device = devicesBySession.get(sessionId);
    companionSessions.delete(sessionId);
    for (const [requestId, pending] of pendingRequests) {
      if (pending.sessionId === sessionId) {
        pendingRequests.delete(requestId);
      }
    }
    if (device) {
      endHubRemoteSessionsForComputer(device.computer.id);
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
      endHubRemoteSession(tapId);
    },
    stopAgent: (tapId) =>
      Effect.sync(() => {
        endHubRemoteSession(tapId);
      }),
    encodeImage: imageEncoder,
  };

  const remote = new RemoteComputerUse(options?.remoteDriver ?? hubBackedRemoteDriver);

  const pruneExpiredSessions = () => {
    for (const [sessionId, entry] of devicesBySession) {
      if (!hub.shares(sessionId)) {
        devicesBySession.delete(sessionId);
        cleanupSessionBridge(sessionId);
        endHubRemoteSessionsForComputer(entry.computer.id);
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

  const queueCancelForCompanion = (
    companion: CompanionBridgeSession,
    requestId: string,
  ): boolean => {
    const queueIdx = companion.pendingQueue.findIndex((item) => item.requestId === requestId);
    if (queueIdx >= 0) {
      companion.pendingQueue.splice(queueIdx, 1);
      return false;
    }
    if (companion.runningCommands.delete(requestId)) {
      if (!companion.pendingCancels.includes(requestId)) {
        companion.pendingCancels.push(requestId);
      }
      return true;
    }
    return false;
  };

  const unsubscribeCompanionBridge = hub.subscribe((memberId, sessionId, event) => {
    const companion = companionSessions.get(sessionId);
    if (!companion || companion.memberId !== memberId) return false;
    if ("cancel" in event) {
      pendingRequests.delete(event.id);
      if (queueCancelForCompanion(companion, event.id)) {
        changed();
      }
      return true;
    }
    const nowMs = clock.currentTimeMillisUnsafe();
    const pendingItem: OpenBotClientComputerPendingCommand = {
      requestId: event.id,
      clientId: companion.clientId,
      memberId,
      agentId: event.agentId,
      agentName: event.agentName,
      agentColor: event.agentColor,
      command: event.command,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
    };
    companion.pendingQueue.push(pendingItem);
    pendingRequests.set(event.id, {
      requestId: event.id,
      clientId: companion.clientId,
      memberId,
      sessionId,
      agentId: event.agentId,
      command: event.command,
      expiresAtMs: nowMs + effectiveWaitMs(event.command),
      polled: false,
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
      for (const session of activeHubRemoteSessions.values()) {
        clearHubIdle(session);
      }
      hub.dispose();
      remote.dispose();
      devicesBySession.clear();
      remoteSessions.clear();
      companionSessions.clear();
      pendingRequests.clear();
      activeHubRemoteSessions.clear();
      stoppedHubRemoteSessions.clear();
      alwaysApprovedByEnv.clear();
      externalSubscribers.clear();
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

    const visibleDeviceIds = new Set(devices.map((device) => device.id));
    const sessions: OpenBotClientComputerSession[] = [];
    for (const entry of remoteSessions.values()) {
      if (memberId !== undefined) {
        const belongsToMember =
          entry.memberId !== undefined && entry.memberId !== null
            ? entry.memberId === memberId
            : entry.computerId !== null
              ? visibleDeviceIds.has(entry.computerId)
              : entry.serverId === memberId;
        if (!belongsToMember) continue;
      }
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
      remoteComputerUseAvailable:
        memberId === undefined
          ? remote.available() || findComputerUseDevice() !== null
          : devices.some((d) => d.computerUse && d.status === "connected"),
      remoteComputerUseActive:
        memberId === undefined
          ? remote.active() || activeHubRemoteSessions.size > 0
          : sessions.some((s) => s.active),
    };
  };

  const grantAlwaysApproval = (envId: string, agentId: string): void => {
    const trimmedEnv = envId.trim();
    const trimmedAgent = agentId.trim();
    if (!trimmedEnv || !trimmedAgent) return;
    const allowed = alwaysApprovedByEnv.get(trimmedEnv) ?? new Set<string>();
    allowed.add(trimmedAgent);
    alwaysApprovedByEnv.set(trimmedEnv, allowed);
  };

  const revokeAlwaysApproval = (envId: string, agentId?: string): void => {
    if (agentId === undefined) {
      alwaysApprovedByEnv.delete(envId);
      return;
    }
    const allowed = alwaysApprovedByEnv.get(envId);
    allowed?.delete(agentId);
    if (allowed?.size === 0) alwaysApprovedByEnv.delete(envId);
  };

  const isAlwaysApproved = (envId: string, agentId: string): boolean =>
    alwaysApprovedByEnv.get(envId)?.has(agentId) === true;

  const isSessionStopped = (serverId: string, agentId: string): boolean => {
    const tapId = remoteComputerUseId(serverId, agentId);
    return stoppedHubRemoteSessions.has(tapId) || remote.stopped(serverId, agentId);
  };

  const reapproveSession = (serverId: string, agentId: string): boolean => {
    const tapId = remoteComputerUseId(serverId, agentId);
    const wasHubStopped = stoppedHubRemoteSessions.delete(tapId);
    const wasRemoteStopped = remote.stopped(serverId, agentId);
    if (wasRemoteStopped) {
      // Ending server's stopped mark requires clearing only if we track reapproval;
      // RemoteComputerUse clears #stopped in #begin when call() runs, so track explicit reapproval.
      reapprovedExternalTapIds.add(tapId);
    }
    if (wasHubStopped || wasRemoteStopped) {
      changed();
      return true;
    }
    return false;
  };

  const reapprovedExternalTapIds = new Set<string>();

  const setPresence = Effect.fn("OpenBot.clientComputerSetPresence")(function* (
    memberId: string,
    sessionId: string,
    presence: ClientComputerPresenceInput,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const existingBefore = devicesBySession.get(sessionId);
    hub.setPresence(memberId, sessionId, presence);
    if (!presence.sharing || !hub.shares(sessionId)) {
      devicesBySession.delete(sessionId);
      cleanupSessionBridge(sessionId);
      if (existingBefore) {
        endHubRemoteSessionsForComputer(existingBefore.computer.id);
      }
    } else {
      const normalizedName = (() => {
        try {
          return clientComputerName(presence.computer.name);
        } catch {
          return presence.computer.name.trim() || "Computer";
        }
      })();
      if (presence.computer.access === "full") {
        alwaysApprovedByEnv.delete(memberId);
        alwaysApprovedByEnv.delete(presence.computer.id);
      }
      devicesBySession.set(sessionId, {
        memberId,
        sessionId,
        computer: {
          id: presence.computer.id,
          name: normalizedName,
          platform: presence.computer.platform,
          home: presence.computer.home,
          shell: presence.computer.shell,
          access: presence.computer.access,
          computerUse: presence.computer.computerUse === true,
        },
        ...(existingBefore?.displays !== undefined ? { displays: existingBefore.displays } : {}),
        ...(existingBefore?.capabilities !== undefined
          ? { capabilities: existingBefore.capabilities }
          : {}),
        status: "connected",
        connectedAt: existingBefore?.connectedAt ?? nowIso,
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
    const existing = devicesBySession.get(sessionId);
    const existed =
      devicesBySession.delete(sessionId) ||
      companionSessions.has(sessionId) ||
      hub.shares(sessionId);
    cleanupSessionBridge(sessionId);
    if (existing) {
      endHubRemoteSessionsForComputer(existing.computer.id);
    }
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
      companion.runningCommands.delete(answer.id);
      const cancelIdx = companion.pendingCancels.indexOf(answer.id);
      if (cancelIdx >= 0) companion.pendingCancels.splice(cancelIdx, 1);
    }
    return hub.resolve(memberId, sessionId, answer);
  };

  const subscribe = (deliver: ClientComputerDeliver): (() => void) => {
    externalSubscribers.add(deliver);
    const unsub = hub.subscribe(deliver);
    return () => {
      externalSubscribers.delete(deliver);
      unsub();
    };
  };

  const cancelPendingRequest = (requestId: string): boolean => {
    const pending = pendingRequests.get(requestId);
    if (!pending) return false;
    pendingRequests.delete(requestId);
    const companion = companionSessions.get(pending.clientId);
    if (companion) {
      queueCancelForCompanion(companion, requestId);
    }
    for (const deliver of externalSubscribers) {
      deliver(pending.memberId, pending.sessionId, {
        type: "client-computer-command",
        id: requestId,
        cancel: true,
      });
    }
    hub.resolve(pending.memberId, pending.sessionId, {
      id: requestId,
      ok: false,
      error: "Command was cancelled.",
      code: "denied",
    });
    changed();
    return true;
  };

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

  const turnNoteForMember = (memberId: string): string =>
    userComputerTurnNote(hub.computers(memberId));

  const remoteTools = Effect.fn("OpenBot.clientComputerRemoteTools")(function* (
    tool: string | null,
    computerId?: string | null,
  ): Effect.fn.Return<OpenBotClientComputerCommandResult, OpenBotChannelError> {
    if (tool !== null && REMOTE_HIDDEN_TOOLS.has(tool)) {
      return yield* mapClientComputerFailure({
        code: "failed",
        message: `No Computer Use tool has the name "${tool}". Call computer_tools.`,
      });
    }
    const useHubTarget =
      computerId !== undefined && computerId !== null
        ? findComputerUseDevice(computerId)
        : !hasExternalRemoteDriver || !remote.available()
          ? findComputerUseDevice()
          : null;

    if (useHubTarget === null && hasExternalRemoteDriver) {
      return yield* remote.tools(tool).pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
    }
    pruneExpiredSessions();
    const target = useHubTarget ?? findComputerUseDevice(computerId);
    if (target === null) {
      return yield* mapClientComputerFailure({
        code: "not-shared",
        message: "Computer Use is not ready on this computer.",
      });
    }
    const result = yield* clientComputer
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
    return {
      ...result,
      text: tool === null ? filterHiddenToolLines(result.text) : result.text,
    };
  });

  const remoteCall = Effect.fn("OpenBot.clientComputerRemoteCall")(function* (
    agent: RemoteComputerUseAgent,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    computerId?: string | null,
  ): Effect.fn.Return<OpenBotClientComputerCommandResult, OpenBotChannelError> {
    if (REMOTE_HIDDEN_TOOLS.has(tool)) {
      return yield* mapClientComputerFailure({
        code: "failed",
        message: `The tool "${tool}" is not available. Call computer_tools.`,
      });
    }
    const validatedCommand = yield* Effect.try({
      try: () =>
        decodeClientComputerCommand({ kind: "computer_use", tool, arguments: { ...args } }),
      catch: () =>
        refused(
          `Invalid computer_use call: tool must be a valid name and arguments must be at most ${CLIENT_COMPUTER_LIMITS.toolArguments} characters as JSON.`,
        ),
    });
    const validatedTool = validatedCommand.kind === "computer_use" ? validatedCommand.tool : tool;
    const sizedArgs = withScreenshotSize(
      validatedTool,
      validatedCommand.kind === "computer_use" ? validatedCommand.arguments : args,
    );

    const tapId = remoteComputerUseId(agent.serverId, agent.agentId);
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const approvalDeadline = DateTime.toEpochMillis(now) + 120_000;

    const useHubTarget =
      computerId !== undefined && computerId !== null
        ? findComputerUseDevice(computerId)
        : !hasExternalRemoteDriver || !remote.available()
          ? findComputerUseDevice()
          : null;

    if (useHubTarget === null && hasExternalRemoteDriver) {
      if (remote.stopped(agent.serverId, agent.agentId) && !reapprovedExternalTapIds.has(tapId)) {
        return yield* mapClientComputerFailure({
          code: "denied",
          message:
            "Computer Use was stopped for this agent. Re-approval is required before resuming.",
        });
      }
      reapprovedExternalTapIds.delete(tapId);
      const refusedError = remote.refusal(agent, validatedTool);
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
      return yield* remote.call(agent, validatedTool, sizedArgs, approvalDeadline).pipe(
        Effect.map((result) => ({ ...result, text: redactSecrets(result.text) })),
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
    }

    pruneExpiredSessions();
    if (stoppedHubRemoteSessions.has(tapId)) {
      return yield* mapClientComputerFailure({
        code: "denied",
        message:
          "Computer Use was stopped for this agent. Re-approval is required before resuming.",
      });
    }
    const target = useHubTarget ?? findComputerUseDevice(computerId);
    if (target === null) {
      return yield* mapClientComputerFailure({
        code: "not-shared",
        message: "Computer Use is not ready on this computer.",
      });
    }
    if (
      target.computer.access === "ask" &&
      !isAlwaysApproved(agent.serverId, agent.agentId) &&
      hiddenFromApproval({ kind: "computer_use", tool: validatedTool, arguments: sizedArgs })
    ) {
      return yield* mapClientComputerFailure({
        code: "failed",
        message: COMPUTER_USE_HIDDEN_FROM_APPROVAL,
      });
    }

    let hubSession = activeHubRemoteSessions.get(tapId);
    if (!hubSession) {
      hubSession = {
        agent,
        computerId: target.computer.id,
        turn: Semaphore.makeUnsafe(1),
        inFlight: 0,
        completedCalls: 0,
        idle: undefined,
        startedAt: remoteSessions.get(tapId)?.startedAt ?? nowIso,
      };
      activeHubRemoteSessions.set(tapId, hubSession);
    } else {
      hubSession.agent = agent;
      hubSession.computerId = target.computer.id;
    }
    remoteSessions.set(tapId, {
      tapId,
      serverId: agent.serverId,
      serverName: agent.serverName,
      agentId: agent.agentId,
      agentName: agent.agentName,
      agentColor: agent.agentColor,
      computerId: target.computer.id,
      memberId: target.memberId,
      startedAt: hubSession.startedAt,
    });
    changed();

    const currentSession = hubSession;
    return yield* currentSession.turn.withPermit(
      Effect.gen(function* () {
        if (
          activeHubRemoteSessions.get(tapId) !== currentSession ||
          stoppedHubRemoteSessions.has(tapId)
        ) {
          return yield* mapClientComputerFailure({
            code: "denied",
            message: "The person stopped Computer Use for this agent.",
          });
        }
        clearHubIdle(currentSession);
        currentSession.inFlight += 1;
        return yield* clientComputer
          .call(
            target.memberId,
            target.computer.id,
            { id: agent.agentId, name: agent.agentName },
            { kind: "computer_use", tool: validatedTool, arguments: sizedArgs },
          )
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                currentSession.completedCalls += 1;
              }),
            ),
            Effect.map((result) => ({ ...result, text: redactSecrets(result.text) })),
            Effect.catchTags({
              ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
            }),
            Effect.ensuring(
              Effect.sync(() => {
                currentSession.inFlight = Math.max(0, currentSession.inFlight - 1);
                if (activeHubRemoteSessions.get(tapId) !== currentSession) return;
                if (currentSession.inFlight === 0) {
                  if (currentSession.completedCalls === 0) {
                    endHubRemoteSession(tapId);
                  } else {
                    touchHubRemoteSession(tapId, currentSession);
                  }
                }
              }),
            ),
          );
      }),
    );
  });

  const stopSessionInternal = Effect.fn("OpenBot.clientComputerStopSession")(function* (input: {
    readonly tapId?: string;
    readonly serverId?: string;
    readonly agentId?: string;
  }) {
    const cancelAgentRequests = (agentId: string) => {
      for (const [requestId, pending] of pendingRequests) {
        if (pending.agentId === agentId) {
          cancelPendingRequest(requestId);
        }
      }
    };
    if (input.tapId !== undefined) {
      const stoppedExternal = yield* remote.stop(input.tapId);
      const hubSession = activeHubRemoteSessions.get(input.tapId);
      const tracked = remoteSessions.get(input.tapId);
      if (hubSession) clearHubIdle(hubSession);
      const stoppedHub = activeHubRemoteSessions.delete(input.tapId);
      reapprovedExternalTapIds.delete(input.tapId);
      const ownerServerId = hubSession?.agent.serverId ?? tracked?.serverId;
      const targetAgentId = hubSession?.agent.agentId ?? tracked?.agentId;
      if (ownerServerId) {
        stoppedHubRemoteSessions.set(input.tapId, ownerServerId);
      }
      if (targetAgentId) {
        cancelAgentRequests(targetAgentId);
      }
      if (stoppedExternal || stoppedHub) changed();
      return stoppedExternal || stoppedHub;
    }
    if (input.serverId !== undefined && input.agentId !== undefined) {
      const tapId = remoteComputerUseId(input.serverId, input.agentId);
      const stoppedExternal = yield* remote.stop(tapId);
      const hubSession = activeHubRemoteSessions.get(tapId);
      if (hubSession) clearHubIdle(hubSession);
      const stoppedHub = activeHubRemoteSessions.delete(tapId);
      reapprovedExternalTapIds.delete(tapId);
      if (stoppedHub || remoteSessions.has(tapId)) {
        stoppedHubRemoteSessions.set(tapId, input.serverId);
      }
      cancelAgentRequests(input.agentId);
      if (stoppedExternal || stoppedHub) changed();
      return stoppedExternal || stoppedHub;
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
        if (entry.agent.serverId === input.serverId) {
          clearHubIdle(entry);
          activeHubRemoteSessions.delete(tapId);
          cancelAgentRequests(entry.agent.agentId);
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
    for (const session of activeHubRemoteSessions.values()) {
      clearHubIdle(session);
    }
    activeHubRemoteSessions.clear();
    stoppedHubRemoteSessions.clear();
    reapprovedExternalTapIds.clear();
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
      if (entry.agent.serverId === serverId) {
        clearHubIdle(entry);
        activeHubRemoteSessions.delete(tapId);
      }
    }
    for (const [tapId, owner] of stoppedHubRemoteSessions) {
      if (owner === serverId) stoppedHubRemoteSessions.delete(tapId);
    }
    remote.endServer(serverId);
    changed();
  };

  const endAllRemoteSessions = (): void => {
    remoteSessions.clear();
    for (const session of activeHubRemoteSessions.values()) {
      clearHubIdle(session);
    }
    activeHubRemoteSessions.clear();
    stoppedHubRemoteSessions.clear();
    reapprovedExternalTapIds.clear();
    remote.endAll();
    changed();
  };

  const requestActionInternal = Effect.fn("OpenBot.clientComputerRequestAction")(function* (input: {
    readonly memberId: string;
    readonly computerId: string;
    readonly agentId: string;
    readonly agentName: string;
    readonly command: OpenBotClientComputerCommand;
    readonly envId?: string;
    readonly requesters?: readonly string[];
  }): Effect.fn.Return<OpenBotClientComputerCommandResult, OpenBotChannelError> {
    let resolvedMemberId = input.memberId;
    if (input.requesters !== undefined) {
      const scoped = computerRequester(input.requesters);
      if (scoped === null) {
        return yield* refused(NOT_SHARED);
      }
      if (resolvedMemberId && resolvedMemberId !== scoped) {
        return yield* refused(NOT_SHARED);
      }
      resolvedMemberId = scoped;
    }

    const validatedCommand = yield* Effect.try({
      try: () => decodeClientComputerCommand(input.command),
      catch: () => refused("Invalid client computer command."),
    });

    const memberComputers = hub.computers(resolvedMemberId);
    const chosen = resolveClientComputerDevice(memberComputers, input.computerId);
    if (!chosen.ok) {
      return yield* refused(chosen.message);
    }
    const target = chosen.computer;

    if (clientComputerNeedsComputerUse(validatedCommand) && !target.computerUse) {
      return yield* refused(computerUseMissing(target));
    }
    if (
      validatedCommand.kind === "computer_use" &&
      REMOTE_HIDDEN_TOOLS.has(validatedCommand.tool)
    ) {
      return yield* refused(
        `The tool "${validatedCommand.tool}" is not available. Call computer_tools.`,
      );
    }
    if (
      validatedCommand.kind === "computer_tools" &&
      validatedCommand.tool !== null &&
      REMOTE_HIDDEN_TOOLS.has(validatedCommand.tool)
    ) {
      return yield* refused(
        `No Computer Use tool has the name "${validatedCommand.tool}". Call computer_tools.`,
      );
    }

    const envId = input.envId?.trim() || resolvedMemberId;
    if (target.access === "ask" && validatedCommand.kind !== "computer_tools") {
      const preapproved =
        validatedCommand.kind === "computer_use"
          ? !isSessionStopped(envId, input.agentId) && isAlwaysApproved(envId, input.agentId)
          : isAlwaysApproved(envId, input.agentId);
      if (!preapproved && hiddenFromApproval(validatedCommand)) {
        return yield* refused(
          validatedCommand.kind === "computer_use"
            ? COMPUTER_USE_HIDDEN_FROM_APPROVAL
            : HIDDEN_FROM_APPROVAL,
        );
      }
    }

    if (validatedCommand.kind === "rename") {
      const check = checkClientComputerRename(memberComputers, target, validatedCommand.name);
      if (check.kind === "noop") return check.result;
      if (check.kind === "conflict") return yield* refused(check.message);
    }

    const commandToSend: OpenBotClientComputerCommand =
      validatedCommand.kind === "computer_use"
        ? {
            kind: "computer_use",
            tool: validatedCommand.tool,
            arguments: withScreenshotSize(validatedCommand.tool, validatedCommand.arguments),
          }
        : validatedCommand;

    const result = yield* clientComputer
      .call(
        resolvedMemberId,
        target.id,
        { id: input.agentId, name: input.agentName },
        commandToSend,
      )
      .pipe(
        Effect.catchTags({
          ClientComputerFailed: (error) => Effect.fail(mapClientComputerFailure(error)),
        }),
      );
    const baseText =
      commandToSend.kind === "computer_tools" && commandToSend.tool === null
        ? filterHiddenToolLines(result.text)
        : result.text;
    return { ...result, text: redactSecrets(baseText) };
  });

  const enforceViewerMember = (
    viewer: ClientComputerViewer | undefined,
    requestedMemberId: string | undefined,
    verb: string,
  ): Effect.Effect<string | undefined, OpenBotChannelError> => {
    if (!viewer || viewer.admin) return Effect.succeed(requestedMemberId);
    if (requestedMemberId !== undefined && requestedMemberId !== viewer.memberId) {
      return Effect.fail(refused(`You can only ${verb} for your own member account.`));
    }
    return Effect.succeed(viewer.memberId);
  };

  const snapshotForViewer = (
    viewer: ClientComputerViewer | undefined,
    requestedMemberId?: string,
  ): OpenBotClientComputerSnapshot =>
    viewer && !viewer.admin ? snapshot(viewer.memberId) : snapshot(requestedMemberId);

  const action = Effect.fn("OpenBot.clientComputerAction")(function* (
    input: OpenBotClientComputerAction,
    viewer?: ClientComputerViewer,
  ): Effect.fn.Return<OpenBotClientComputerResult, OpenBotChannelError> {
    switch (input._tag) {
      case "list": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "list client computers",
        );
        return { _tag: "snapshot" as const, snapshot: snapshot(effectiveMemberId) };
      }
      case "registerPresence": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "register client computer presence",
        );
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const clientId = input.clientId.trim();
            if (!clientId) {
              return yield* refused("clientId is required to register presence.");
            }
            const deviceName = yield* Effect.try({
              try: () => clientComputerName(input.deviceName),
              catch: () => refused("deviceName is required to register presence."),
            });
            const memberId = effectiveMemberId?.trim() || OPENBOT_LOCAL_MEMBER_ID;
            const existingDevice = devicesBySession.get(clientId);
            if (
              viewer &&
              !viewer.admin &&
              existingDevice !== undefined &&
              existingDevice.memberId !== viewer.memberId
            ) {
              return yield* refused(
                "You can only update client computer presence for your own member account.",
              );
            }
            const computerUse = input.computerUseEnabled ?? false;
            const defaultShell = input.platform === "win32" ? "powershell.exe" : "/bin/sh";
            const existingBridge = companionSessions.get(clientId);
            if (!existingBridge || existingBridge.memberId !== memberId) {
              cleanupSessionBridge(clientId);
              companionSessions.set(clientId, {
                clientId,
                memberId,
                pendingQueue: [],
                runningCommands: new Map(),
                pendingCancels: [],
              });
            }
            const nowIso = DateTime.formatIso(yield* DateTime.now);
            const access = input.access ?? "full";
            if (access === "full") {
              alwaysApprovedByEnv.delete(memberId);
              alwaysApprovedByEnv.delete(clientId);
            }
            hub.setPresence(memberId, clientId, {
              sharing: true,
              computer: {
                id: clientId,
                name: deviceName,
                platform: input.platform,
                home: input.home ?? "~",
                shell: input.shell ?? defaultShell,
                access,
                ...(computerUse ? { computerUse: true as const } : {}),
              },
            });
            devicesBySession.set(clientId, {
              memberId,
              sessionId: clientId,
              computer: {
                id: clientId,
                name: deviceName,
                platform: input.platform,
                home: input.home ?? "~",
                shell: input.shell ?? defaultShell,
                access,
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
            return { _tag: "snapshot" as const, snapshot: snapshotForViewer(viewer) };
          }),
        );
      }
      case "unregisterPresence": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "unregister client computer presence",
        );
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const clientId = input.clientId.trim();
            const existing = devicesBySession.get(clientId);
            if (
              existing !== undefined &&
              effectiveMemberId !== undefined &&
              existing.memberId !== effectiveMemberId
            ) {
              if (viewer && !viewer.admin) {
                return yield* refused(
                  "You can only unregister client computer presence for your own member account.",
                );
              }
              return { _tag: "snapshot" as const, snapshot: snapshotForViewer(viewer) };
            }
            sessionEnded(clientId);
            return { _tag: "snapshot" as const, snapshot: snapshotForViewer(viewer) };
          }),
        );
      }
      case "pollPendingCommands": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "poll client computer commands",
        );
        return yield* lock.withPermit(
          Effect.gen(function* () {
            pruneExpiredSessions();
            const clientId = input.clientId.trim();
            const companion = companionSessions.get(clientId);
            if (
              !companion ||
              (effectiveMemberId !== undefined && companion.memberId !== effectiveMemberId)
            ) {
              if (viewer && !viewer.admin && companion && companion.memberId !== viewer.memberId) {
                return yield* refused(
                  "You can only poll client computer commands for your own member account.",
                );
              }
              return {
                _tag: "pendingCommands" as const,
                commands: [],
                cancelledRequestIds: [],
                snapshot: snapshotForViewer(viewer),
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
            for (const cmd of commands) {
              companion.runningCommands.set(cmd.requestId, cmd);
              const pending = pendingRequests.get(cmd.requestId);
              if (pending) pending.polled = true;
            }
            const cancelledRequestIds = companion.pendingCancels.splice(
              0,
              companion.pendingCancels.length,
            );
            return {
              _tag: "pendingCommands" as const,
              commands,
              cancelledRequestIds,
              snapshot: snapshotForViewer(viewer),
            };
          }),
        );
      }
      case "submitCommandResult": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "submit client computer command results",
        );
        return yield* lock.withPermit(
          Effect.gen(function* () {
            pruneExpiredSessions();
            const pending = pendingRequests.get(input.requestId);
            if (
              !pending ||
              (input.clientId !== undefined && pending.clientId !== input.clientId) ||
              (effectiveMemberId !== undefined && pending.memberId !== effectiveMemberId)
            ) {
              if (viewer && !viewer.admin && pending && pending.memberId !== viewer.memberId) {
                return yield* refused(
                  "You can only submit client computer command results for your own member account.",
                );
              }
              return {
                _tag: "commandResultAccepted" as const,
                accepted: false,
                snapshot: snapshotForViewer(viewer),
              };
            }
            pendingRequests.delete(input.requestId);
            const companion = companionSessions.get(pending.clientId);
            if (companion) {
              const idx = companion.pendingQueue.findIndex(
                (item) => item.requestId === input.requestId,
              );
              if (idx >= 0) companion.pendingQueue.splice(idx, 1);
              companion.runningCommands.delete(input.requestId);
              const cancelIdx = companion.pendingCancels.indexOf(input.requestId);
              if (cancelIdx >= 0) companion.pendingCancels.splice(cancelIdx, 1);
            }

            const isRunTimeoutWithPartialOutput =
              pending.command.kind === "run" &&
              (input.timedOut === true ||
                (input.errorCode === "timeout" &&
                  input.result !== undefined &&
                  input.result !== null));

            let answer: ClientComputerAnswerInput;
            if (isRunTimeoutWithPartialOutput && pending.command.kind === "run") {
              answer = {
                id: input.requestId,
                ok: true,
                result: {
                  text: redactSecrets(
                    formatRunTimeoutText(pending.command.timeoutMs, input.result?.text),
                  ),
                  image: null,
                },
              };
            } else {
              const hasError =
                input.error !== undefined && input.error !== null && input.error.length > 0;
              answer =
                hasError || input.result === undefined || input.result === null
                  ? {
                      id: input.requestId,
                      ok: false,
                      error: redactSecrets(input.error ?? "Command failed on client computer."),
                      code: input.errorCode ?? "failed",
                    }
                  : {
                      id: input.requestId,
                      ok: true,
                      result: {
                        text: redactSecrets(input.result.text),
                        image: input.result.image,
                      },
                    };
            }
            const accepted = hub.resolve(pending.memberId, pending.sessionId, answer);
            return {
              _tag: "commandResultAccepted" as const,
              accepted,
              snapshot: snapshotForViewer(viewer),
            };
          }),
        );
      }
      case "cancelCommand": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "cancel client computer commands",
        );
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const pending = pendingRequests.get(input.requestId);
            if (
              pending &&
              ((effectiveMemberId !== undefined && pending.memberId !== effectiveMemberId) ||
                (input.clientId !== undefined && pending.clientId !== input.clientId))
            ) {
              if (viewer && !viewer.admin) {
                return yield* refused(
                  "You can only cancel client computer commands for your own member account.",
                );
              }
              return {
                _tag: "commandResultAccepted" as const,
                accepted: false,
                snapshot: snapshotForViewer(viewer),
              };
            }
            const cancelled = cancelPendingRequest(input.requestId);
            return {
              _tag: "commandResultAccepted" as const,
              accepted: cancelled,
              snapshot: snapshotForViewer(viewer),
            };
          }),
        );
      }
      case "disconnectDevice": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "disconnect client computers",
        );
        return yield* lock.withPermit(
          Effect.gen(function* () {
            pruneExpiredSessions();
            const targets: string[] = [];
            if (input.sessionId !== undefined) {
              const entry = devicesBySession.get(input.sessionId);
              if (
                viewer &&
                !viewer.admin &&
                entry !== undefined &&
                entry.memberId !== viewer.memberId
              ) {
                return yield* refused(
                  "You can only disconnect client computers for your own member account.",
                );
              }
              if (
                (entry !== undefined &&
                  (effectiveMemberId === undefined || entry.memberId === effectiveMemberId)) ||
                (entry === undefined && (!viewer || viewer.admin) && hub.shares(input.sessionId))
              ) {
                targets.push(input.sessionId);
              }
            } else if (input.computerId !== undefined) {
              for (const entry of devicesBySession.values()) {
                if (
                  entry.computer.id === input.computerId &&
                  (effectiveMemberId === undefined || entry.memberId === effectiveMemberId)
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
              const existing = devicesBySession.get(sessionId);
              devicesBySession.delete(sessionId);
              cleanupSessionBridge(sessionId);
              if (existing) endHubRemoteSessionsForComputer(existing.computer.id);
              hub.sessionEnded(sessionId);
            }
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshotForViewer(viewer) };
          }),
        );
      }
      case "stopSession": {
        if (viewer && !viewer.admin) {
          const viewerDeviceIds = new Set(
            [...devicesBySession.values()]
              .filter((d) => d.memberId === viewer.memberId)
              .map((d) => d.computer.id),
          );
          const candidateTapId =
            input.tapId ??
            (input.serverId !== undefined && input.agentId !== undefined
              ? remoteComputerUseId(input.serverId, input.agentId)
              : undefined);
          if (candidateTapId === undefined) {
            return yield* refused(
              "Non-admin members can only stop remote sessions running on their own computer.",
            );
          }
          const targetSession = remoteSessions.get(candidateTapId);
          const ownsTarget = targetSession
            ? targetSession.computerId !== null && viewerDeviceIds.has(targetSession.computerId)
            : input.serverId !== undefined &&
              input.agentId !== undefined &&
              input.serverId === viewer.memberId &&
              (input.tapId === undefined ||
                input.tapId === remoteComputerUseId(input.serverId, input.agentId));
          if (!ownsTarget) {
            return yield* refused(
              "You can only stop remote sessions running on your own computer.",
            );
          }
        }
        const stopped = yield* stopSession({
          ...(input.tapId !== undefined ? { tapId: input.tapId } : {}),
          ...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
          ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        });
        return { _tag: "stopped" as const, stopped, snapshot: snapshotForViewer(viewer) };
      }
      case "reapproveSession": {
        if (viewer && !viewer.admin) {
          const tapId = remoteComputerUseId(input.serverId, input.agentId);
          const session = remoteSessions.get(tapId);
          const ownsDevice = session
            ? session.computerId !== null &&
              [...devicesBySession.values()].some(
                (d) => d.memberId === viewer.memberId && d.computer.id === session.computerId,
              )
            : input.serverId === viewer.memberId;
          if (!ownsDevice) {
            return yield* refused("You can only re-approve sessions running on your own computer.");
          }
        }
        reapproveSession(input.serverId, input.agentId);
        return { _tag: "snapshot" as const, snapshot: snapshotForViewer(viewer) };
      }
      case "setApprovalScope": {
        if (viewer && !viewer.admin && input.envId !== viewer.memberId) {
          return yield* refused("You can only manage approval scopes for your own member account.");
        }
        if (input.always) {
          grantAlwaysApproval(input.envId, input.agentId);
        } else {
          revokeAlwaysApproval(input.envId, input.agentId);
        }
        return { _tag: "snapshot" as const, snapshot: snapshotForViewer(viewer) };
      }
      case "requestAction": {
        const effectiveMemberId = yield* enforceViewerMember(
          viewer,
          input.memberId,
          "request client computer actions",
        );
        const result = yield* requestActionInternal({
          memberId: effectiveMemberId ?? OPENBOT_LOCAL_MEMBER_ID,
          computerId: input.computerId,
          agentId: input.agentId,
          agentName: input.agentName,
          command: input.command,
          ...(input.envId !== undefined ? { envId: input.envId } : {}),
          ...(input.requesters !== undefined ? { requesters: input.requesters } : {}),
        });
        return { _tag: "actionResult" as const, result, snapshot: snapshotForViewer(viewer) };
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
    cancelCommand: cancelPendingRequest,
    grantAlwaysApproval,
    revokeAlwaysApproval,
    isAlwaysApproved,
    isSessionStopped,
    reapproveSession,
    turnNoteForMember,
    remoteTools,
    remoteCall,
    stopSession,
    endRemoteServer,
    endAllRemoteSessions,
  };
});
