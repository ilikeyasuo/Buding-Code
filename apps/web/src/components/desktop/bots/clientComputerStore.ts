import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotClientComputerAccess,
  OpenBotClientComputerCommand,
  OpenBotClientComputerPendingCommand,
  OpenBotClientComputerPlatform,
} from "@t3tools/contracts/openbotClientComputer";
import { useSyncExternalStore } from "react";

import { isMacPlatform, isWindowsPlatform, randomUUID } from "../../../lib/utils";

const STORAGE_KEY = "t3code:openbot-client-computer:v1";
const MAX_RECENT_COMMANDS = 20;
const MAX_DEVICE_NAME_LENGTH = 80;
const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;

export type ClientComputerConnectionStatus = "idle" | "connecting" | "connected" | "error";

export type ClientComputerApprovalDecision =
  | "allow"
  | "deny"
  | "allow-all"
  | "cancelled"
  | "timeout";

export type ClientComputerCommandOutcome = "allowed" | "denied" | "error";

export interface ClientComputerSettings {
  readonly enabled: boolean;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly accessMode: OpenBotClientComputerAccess;
  readonly targetEnvironmentId: EnvironmentId | null;
}

export interface PendingClientComputerApproval {
  readonly requestId: string;
  readonly environmentId: EnvironmentId;
  readonly pending: OpenBotClientComputerPendingCommand;
  readonly receivedAt: string;
}

export interface ClientComputerCommandLogEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly agentName: string;
  readonly commandKind: OpenBotClientComputerCommand["kind"];
  readonly summary: string;
  readonly outcome: ClientComputerCommandOutcome;
  readonly detail: string | null;
}

export interface ClientComputerRuntimeState {
  readonly connectionStatus: ClientComputerConnectionStatus;
  readonly lastError: string | null;
  readonly lastHeartbeatAt: string | null;
  readonly registeredEnvironmentId: EnvironmentId | null;
  readonly pendingApproval: PendingClientComputerApproval | null;
  readonly pendingApprovalCount: number;
  readonly recentCommands: readonly ClientComputerCommandLogEntry[];
}

interface QueuedApproval {
  readonly approval: PendingClientComputerApproval;
  readonly resolve: (decision: ClientComputerApprovalDecision) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function detectClientPlatform(): OpenBotClientComputerPlatform {
  if (typeof window !== "undefined") {
    const bridgePlatform = window.desktopBridge?.getClientPlatform?.();
    if (bridgePlatform === "darwin" || bridgePlatform === "win32" || bridgePlatform === "linux") {
      return bridgePlatform;
    }
  }
  const rawPlatform =
    typeof navigator !== "undefined" ? `${navigator.platform} ${navigator.userAgent}` : "";
  if (isMacPlatform(rawPlatform)) return "darwin";
  if (isWindowsPlatform(rawPlatform)) return "win32";
  return "linux";
}

function defaultClientDeviceName(): string {
  const platform = detectClientPlatform();
  const osLabel = platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux";
  if (typeof window === "undefined") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Default device identifier sent over protocol.
    return `${osLabel} Client`;
  }
  if (window.desktopBridge !== undefined) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Default device identifier sent over protocol.
    return `${osLabel} Desktop`;
  }
  const host = window.location?.hostname?.trim() ?? "";
  if (host && host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
    return `${osLabel} (${host})`.slice(0, MAX_DEVICE_NAME_LENGTH);
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Default device identifier sent over protocol.
  return `${osLabel} Browser`;
}

function sanitizeDeviceName(value: string, fallback: string): string {
  const trimmed = value.trim().slice(0, MAX_DEVICE_NAME_LENGTH);
  return trimmed.length > 0 ? trimmed : fallback;
}

export function summarizeClientComputerCommand(command: OpenBotClientComputerCommand): string {
  switch (command.kind) {
    case "screenshot":
      return "screenshot";
    case "rename":
      return `rename → ${command.name}`;
    case "open":
      return `open ${command.target}`;
    case "run":
      return `run: ${command.command.slice(0, 64)}`;
    case "read_file":
      return `read_file ${command.path}`;
    case "write_file":
      return `${command.append ? "append_file" : "write_file"} ${command.path}`;
    case "list_directory":
      return `list_directory ${command.path}`;
    case "computer_tools":
      return command.tool ? `computer_tools (${command.tool})` : "computer_tools";
    case "computer_use":
      return `computer_use: ${command.tool}`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createInitialSettings(): ClientComputerSettings {
  return {
    enabled: false,
    deviceId: randomUUID(),
    deviceName: defaultClientDeviceName(),
    accessMode: "ask",
    targetEnvironmentId: null,
  };
}

function writePersistedSettings(next: ClientComputerSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private browsing errors.
  }
}

function loadInitialSettings(): ClientComputerSettings {
  const fallback = createInitialSettings();
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      writePersistedSettings(fallback);
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      writePersistedSettings(fallback);
      return fallback;
    }
    const deviceId =
      typeof parsed.deviceId === "string" && parsed.deviceId.trim().length > 0
        ? parsed.deviceId.trim()
        : fallback.deviceId;
    const deviceName =
      typeof parsed.deviceName === "string"
        ? sanitizeDeviceName(parsed.deviceName, fallback.deviceName)
        : fallback.deviceName;
    const accessMode: OpenBotClientComputerAccess =
      parsed.accessMode === "full" || parsed.accessMode === "ask" ? parsed.accessMode : "ask";
    const enabled = parsed.enabled === true;
    const targetEnvironmentId =
      typeof parsed.targetEnvironmentId === "string" && parsed.targetEnvironmentId.trim().length > 0
        ? (parsed.targetEnvironmentId.trim() as EnvironmentId)
        : null;
    const normalized: ClientComputerSettings = {
      enabled,
      deviceId,
      deviceName,
      accessMode,
      targetEnvironmentId,
    };
    if (deviceId !== parsed.deviceId) {
      writePersistedSettings(normalized);
    }
    return normalized;
  } catch {
    writePersistedSettings(fallback);
    return fallback;
  }
}

const SERVER_SETTINGS_SNAPSHOT: ClientComputerSettings = {
  enabled: false,
  deviceId: "",
  deviceName: "Client Computer",
  accessMode: "ask",
  targetEnvironmentId: null,
};

const INITIAL_RUNTIME: ClientComputerRuntimeState = {
  connectionStatus: "idle",
  lastError: null,
  lastHeartbeatAt: null,
  registeredEnvironmentId: null,
  pendingApproval: null,
  pendingApprovalCount: 0,
  recentCommands: [],
};

let settingsState: ClientComputerSettings | null = null;
let runtimeState: ClientComputerRuntimeState = INITIAL_RUNTIME;
const approvalQueue: QueuedApproval[] = [];

const settingsListeners = new Set<() => void>();
const runtimeListeners = new Set<() => void>();

function ensureSettingsLoaded(): ClientComputerSettings {
  if (settingsState === null) {
    settingsState = loadInitialSettings();
  }
  return settingsState;
}

function emitSettings(): void {
  for (const listener of settingsListeners) listener();
}

function emitRuntime(): void {
  for (const listener of runtimeListeners) listener();
}

function subscribeSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

function subscribeRuntime(listener: () => void): () => void {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

export function getClientComputerSettings(): ClientComputerSettings {
  return ensureSettingsLoaded();
}

export function setClientComputerSettings(patch: Partial<ClientComputerSettings>): void {
  const current = ensureSettingsLoaded();
  const next: ClientComputerSettings = {
    enabled: patch.enabled ?? current.enabled,
    deviceId:
      patch.deviceId !== undefined && patch.deviceId.trim().length > 0
        ? patch.deviceId.trim()
        : current.deviceId,
    deviceName:
      patch.deviceName !== undefined
        ? sanitizeDeviceName(patch.deviceName, current.deviceName)
        : current.deviceName,
    accessMode: patch.accessMode ?? current.accessMode,
    targetEnvironmentId:
      patch.targetEnvironmentId !== undefined
        ? patch.targetEnvironmentId
        : current.targetEnvironmentId,
  };
  if (
    next.enabled === current.enabled &&
    next.deviceId === current.deviceId &&
    next.deviceName === current.deviceName &&
    next.accessMode === current.accessMode &&
    next.targetEnvironmentId === current.targetEnvironmentId
  ) {
    return;
  }
  settingsState = next;
  writePersistedSettings(next);
  emitSettings();
}

function getClientComputerRuntime(): ClientComputerRuntimeState {
  return runtimeState;
}

export function updateClientComputerRuntime(
  patch: Partial<
    Pick<
      ClientComputerRuntimeState,
      "connectionStatus" | "lastError" | "lastHeartbeatAt" | "registeredEnvironmentId"
    >
  >,
): void {
  const next: ClientComputerRuntimeState = {
    ...runtimeState,
    ...patch,
  };
  if (
    next.connectionStatus === runtimeState.connectionStatus &&
    next.lastError === runtimeState.lastError &&
    next.lastHeartbeatAt === runtimeState.lastHeartbeatAt &&
    next.registeredEnvironmentId === runtimeState.registeredEnvironmentId
  ) {
    return;
  }
  runtimeState = next;
  emitRuntime();
}

function syncApprovalQueueToRuntime(): void {
  const head = approvalQueue[0]?.approval ?? null;
  const count = approvalQueue.length;
  if (runtimeState.pendingApproval === head && runtimeState.pendingApprovalCount === count) {
    return;
  }
  runtimeState = {
    ...runtimeState,
    pendingApproval: head,
    pendingApprovalCount: count,
  };
  emitRuntime();
}

export function requestClientComputerApproval(input: {
  readonly environmentId: EnvironmentId;
  readonly pending: OpenBotClientComputerPendingCommand;
  readonly timeoutMs?: number;
}): Promise<ClientComputerApprovalDecision> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
  return new Promise<ClientComputerApprovalDecision>((resolve) => {
    const approval: PendingClientComputerApproval = {
      requestId: input.pending.requestId,
      environmentId: input.environmentId,
      pending: input.pending,
      receivedAt: new Date().toISOString(),
    };
    const timer = setTimeout(() => {
      const idx = approvalQueue.findIndex(
        (entry) => entry.approval.requestId === approval.requestId,
      );
      if (idx >= 0) {
        approvalQueue.splice(idx, 1);
        syncApprovalQueueToRuntime();
        resolve("timeout");
      }
    }, timeoutMs);
    approvalQueue.push({ approval, resolve, timer });
    syncApprovalQueueToRuntime();
  });
}

export function resolveCurrentClientComputerApproval(
  decision: "allow" | "deny" | "allow-all",
): void {
  const current = approvalQueue.shift();
  if (!current) return;
  clearTimeout(current.timer);
  if (decision === "allow-all") {
    setClientComputerSettings({ accessMode: "full" });
    const remaining = approvalQueue.splice(0, approvalQueue.length);
    syncApprovalQueueToRuntime();
    current.resolve("allow-all");
    for (const item of remaining) {
      clearTimeout(item.timer);
      item.resolve("allow");
    }
    return;
  }
  syncApprovalQueueToRuntime();
  current.resolve(decision);
}

export function cancelAllClientComputerApprovals(): void {
  if (approvalQueue.length === 0) return;
  const removed = approvalQueue.splice(0, approvalQueue.length);
  syncApprovalQueueToRuntime();
  for (const item of removed) {
    clearTimeout(item.timer);
    item.resolve("cancelled");
  }
}

export function recordClientComputerCommand(entry: ClientComputerCommandLogEntry): void {
  const nextCommands = [entry, ...runtimeState.recentCommands].slice(0, MAX_RECENT_COMMANDS);
  runtimeState = {
    ...runtimeState,
    recentCommands: nextCommands,
  };
  emitRuntime();
}

export function clearClientComputerHistory(): void {
  if (runtimeState.recentCommands.length === 0) return;
  runtimeState = {
    ...runtimeState,
    recentCommands: [],
  };
  emitRuntime();
}

export function useClientComputerSettings(): ClientComputerSettings {
  return useSyncExternalStore(
    subscribeSettings,
    getClientComputerSettings,
    () => SERVER_SETTINGS_SNAPSHOT,
  );
}

export function useClientComputerRuntime(): ClientComputerRuntimeState {
  return useSyncExternalStore(subscribeRuntime, getClientComputerRuntime, () => INITIAL_RUNTIME);
}
