import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";

export interface ScreenAskInitialImage {
  readonly imageBase64: string;
  readonly mimeType: string;
}

export interface ScreenAskSelectionBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenAskOpenOptions {
  readonly environmentId?: EnvironmentId | null;
  readonly agentId?: string | null;
  readonly windowTitle?: string | null;
  readonly initialImage?: ScreenAskInitialImage | null;
  readonly initialDraft?: string | null;
  readonly selectionBounds?: ScreenAskSelectionBounds | null;
}

export interface ScreenAskState {
  readonly open: boolean;
  readonly sessionKey: number;
  readonly environmentId: EnvironmentId | null;
  readonly agentId: string | null;
  readonly windowTitle: string | null;
  readonly initialImage: ScreenAskInitialImage | null;
  readonly initialDraft: string | null;
  readonly selectionBounds: ScreenAskSelectionBounds | null;
}

const DEFAULT_DESKTOP_SCREEN_ASK_SHORTCUT = "CommandOrControl+Shift+A";
const SHORTCUT_STORAGE_KEY = "t3:openbot-screen-ask-shortcut";

export function getScreenAskShortcutPreference(): string | null {
  if (typeof window === "undefined") return DEFAULT_DESKTOP_SCREEN_ASK_SHORTCUT;
  try {
    const raw = window.localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (raw === null) return DEFAULT_DESKTOP_SCREEN_ASK_SHORTCUT;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return DEFAULT_DESKTOP_SCREEN_ASK_SHORTCUT;
  }
}

export function setScreenAskShortcutPreference(accelerator: string | null): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SHORTCUT_STORAGE_KEY, accelerator?.trim() ?? "");
  } catch {}
}

const INITIAL_STATE: ScreenAskState = {
  open: false,
  sessionKey: 0,
  environmentId: null,
  agentId: null,
  windowTitle: null,
  initialImage: null,
  initialDraft: null,
  selectionBounds: null,
};

let state: ScreenAskState = INITIAL_STATE;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function openScreenAsk(options?: ScreenAskOpenOptions) {
  state = {
    open: true,
    sessionKey: state.sessionKey + 1,
    environmentId: options?.environmentId ?? null,
    agentId: options?.agentId ?? null,
    windowTitle: options?.windowTitle ?? null,
    initialImage: options?.initialImage ?? null,
    initialDraft: options?.initialDraft ?? null,
    selectionBounds: options?.selectionBounds ?? null,
  };
  emit();
}

export function closeScreenAsk() {
  if (!state.open) return;
  state = {
    ...state,
    open: false,
  };
  emit();
}

export function toggleScreenAsk(options?: ScreenAskOpenOptions) {
  if (state.open) {
    closeScreenAsk();
  } else {
    openScreenAsk(options);
  }
}

export function useScreenAskState(): ScreenAskState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
    () => INITIAL_STATE,
  );
}
