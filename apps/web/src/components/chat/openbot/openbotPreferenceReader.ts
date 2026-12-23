import { useSyncExternalStore } from "react";

export const OPENBOT_PREFERENCES_STORAGE_KEY = "t3code:openbot-preferences:v1";
export const OPENBOT_PREFERENCES_CHANGED_EVENT = "t3code:openbot-preferences-changed";

interface OpenBotBooleanPreferences {
  readonly compactMessageActions: boolean;
  readonly restoreLastWorkspace: boolean;
  readonly showAgentSteps: boolean;
}

const DEFAULTS: OpenBotBooleanPreferences = {
  compactMessageActions: true,
  restoreLastWorkspace: true,
  showAgentSteps: false,
};

function readSnapshot(): OpenBotBooleanPreferences {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const raw = window.localStorage.getItem(OPENBOT_PREFERENCES_STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULTS;
    const record = parsed as Record<string, unknown>;
    return {
      compactMessageActions:
        typeof record.compactMessageActions === "boolean"
          ? record.compactMessageActions
          : DEFAULTS.compactMessageActions,
      restoreLastWorkspace:
        typeof record.restoreLastWorkspace === "boolean"
          ? record.restoreLastWorkspace
          : DEFAULTS.restoreLastWorkspace,
      showAgentSteps:
        typeof record.showAgentSteps === "boolean"
          ? record.showAgentSteps
          : DEFAULTS.showAgentSteps,
    };
  } catch {
    return DEFAULTS;
  }
}

let cached = readSnapshot();

function refreshSnapshot(): OpenBotBooleanPreferences {
  const next = readSnapshot();
  if (
    next.compactMessageActions !== cached.compactMessageActions ||
    next.restoreLastWorkspace !== cached.restoreLastWorkspace ||
    next.showAgentSteps !== cached.showAgentSteps
  ) {
    cached = next;
  }
  return cached;
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const notify = () => {
    refreshSnapshot();
    listener();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== OPENBOT_PREFERENCES_STORAGE_KEY) return;
    notify();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(OPENBOT_PREFERENCES_CHANGED_EVENT, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(OPENBOT_PREFERENCES_CHANGED_EVENT, notify);
  };
}

export function readOpenBotBooleanPreference<Key extends keyof OpenBotBooleanPreferences>(
  key: Key,
): OpenBotBooleanPreferences[Key] {
  return refreshSnapshot()[key];
}

export function useOpenBotCompactMessageActions(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => cached.compactMessageActions,
    () => DEFAULTS.compactMessageActions,
  );
}

export function useOpenBotRestoreLastWorkspace(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => cached.restoreLastWorkspace,
    () => DEFAULTS.restoreLastWorkspace,
  );
}
