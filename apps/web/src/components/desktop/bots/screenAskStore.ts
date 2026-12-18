import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export interface ScreenAskOpenOptions {
  readonly environmentId?: EnvironmentId | null;
  readonly agentId?: string | null;
  readonly windowTitle?: string | null;
}

export interface ScreenAskState {
  readonly open: boolean;
  readonly sessionKey: number;
  readonly environmentId: EnvironmentId | null;
  readonly agentId: string | null;
  readonly windowTitle: string | null;
}

const INITIAL_STATE: ScreenAskState = {
  open: false,
  sessionKey: 0,
  environmentId: null,
  agentId: null,
  windowTitle: null,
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
