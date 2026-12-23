import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { OpenBotChatHistoryEntry } from "./openbotChatHistory";
import type { OpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";

export const OPENBOT_PREFERENCES_STORAGE_KEY = "t3code:openbot-preferences:v1";
export const OPENBOT_PREFERENCES_CHANGED_EVENT = "t3code:openbot-preferences-changed";
export const OPENBOT_LAST_WORKSPACE_STORAGE_KEY = "t3code:openbot-last-workspace:v1";

const DEFAULT_RESTORE_LAST_WORKSPACE = true;

export interface SavedOpenBotWorkspace {
  readonly entry: OpenBotChatHistoryEntry | null;
  readonly modal: Exclude<OpenBotWorkspaceModal, "search"> | null;
  readonly itemId: string | null;
}

type WorkspaceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(storage?: WorkspaceStorage): WorkspaceStorage | null {
  if (storage) return storage;
  return typeof window === "undefined" ? null : window.localStorage;
}

export function readRestoreLastWorkspacePreference(storage?: WorkspaceStorage): boolean {
  const target = resolveStorage(storage);
  if (!target) return DEFAULT_RESTORE_LAST_WORKSPACE;
  try {
    const raw = target.getItem(OPENBOT_PREFERENCES_STORAGE_KEY);
    if (!raw) return DEFAULT_RESTORE_LAST_WORKSPACE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_RESTORE_LAST_WORKSPACE;
    const value = (parsed as Record<string, unknown>).restoreLastWorkspace;
    return typeof value === "boolean" ? value : DEFAULT_RESTORE_LAST_WORKSPACE;
  } catch {
    return DEFAULT_RESTORE_LAST_WORKSPACE;
  }
}

function subscribeRestoreLastWorkspacePreference(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== OPENBOT_PREFERENCES_STORAGE_KEY) return;
    onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(OPENBOT_PREFERENCES_CHANGED_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(OPENBOT_PREFERENCES_CHANGED_EVENT, onChange);
  };
}

export function useRestoreLastWorkspacePreference(): boolean {
  return useSyncExternalStore(
    subscribeRestoreLastWorkspacePreference,
    readRestoreLastWorkspacePreference,
    () => DEFAULT_RESTORE_LAST_WORKSPACE,
  );
}

function parseSavedEntry(raw: unknown): OpenBotChatHistoryEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (
    record.kind === "bot" &&
    typeof record.environmentId === "string" &&
    record.environmentId.length > 0 &&
    typeof record.botId === "string" &&
    record.botId.length > 0
  ) {
    return {
      kind: "bot",
      environmentId: record.environmentId as EnvironmentId,
      botId: record.botId,
      ...(typeof record.threadId === "string" && record.threadId.length > 0
        ? { threadId: record.threadId }
        : {}),
    };
  }
  if (
    record.kind === "channel" &&
    typeof record.environmentId === "string" &&
    record.environmentId.length > 0 &&
    typeof record.channelId === "string" &&
    record.channelId.length > 0
  ) {
    return {
      kind: "channel",
      environmentId: record.environmentId as EnvironmentId,
      channelId: record.channelId,
    };
  }
  return null;
}

const RESTORABLE_MODALS = new Set<string>([
  "dashboard",
  "tasks",
  "followUps",
  "archivedThreads",
  "spreadsheet",
  "meet",
  "schedule",
  "workflows",
  "email",
  "crm",
  "vault",
  "integrations",
  "tables",
  "routineFeed",
  "marketplace",
  "library",
  "wrapped",
]);

export function readSavedOpenBotWorkspace(
  storage?: WorkspaceStorage,
): SavedOpenBotWorkspace | null {
  const target = resolveStorage(storage);
  if (!target || !readRestoreLastWorkspacePreference(target)) return null;
  try {
    const raw = target.getItem(OPENBOT_LAST_WORKSPACE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const entry = parseSavedEntry(record.entry);
    const modal =
      typeof record.modal === "string" && RESTORABLE_MODALS.has(record.modal)
        ? (record.modal as Exclude<OpenBotWorkspaceModal, "search">)
        : null;
    const itemId =
      typeof record.itemId === "string" && record.itemId.trim().length > 0
        ? record.itemId.trim()
        : null;
    if (!entry && !modal) return null;
    return { entry, modal, itemId };
  } catch {
    return null;
  }
}

export function writeSavedOpenBotWorkspace(
  workspace: SavedOpenBotWorkspace | null,
  storage?: WorkspaceStorage,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    if (!workspace || (!workspace.entry && !workspace.modal)) {
      target.removeItem(OPENBOT_LAST_WORKSPACE_STORAGE_KEY);
      return;
    }
    target.setItem(OPENBOT_LAST_WORKSPACE_STORAGE_KEY, JSON.stringify(workspace));
  } catch {
    // Storage may be unavailable or full.
  }
}
