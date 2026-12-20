import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

interface OpenBotNotificationFilterState {
  readonly onlyMyAgents: boolean;
  readonly otherAgentKeys: ReadonlyArray<string>;
}

const listeners = new Set<() => void>();
let state: OpenBotNotificationFilterState = {
  onlyMyAgents: false,
  otherAgentKeys: [],
};

export function botNotificationFilterKey(environmentId: EnvironmentId, botId: string): string {
  return `${environmentId}:${botId}`;
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function setOnlyMyAgents(enabled: boolean): void {
  if (state.onlyMyAgents === enabled) return;
  state = { ...state, onlyMyAgents: enabled };
  emit();
}

export function setBotMarkedOtherMember(
  environmentId: EnvironmentId,
  botId: string,
  isOther: boolean,
): void {
  const key = botNotificationFilterKey(environmentId, botId);
  const exists = state.otherAgentKeys.includes(key);
  if (exists === isOther) return;
  state = {
    ...state,
    otherAgentKeys: isOther
      ? [...state.otherAgentKeys, key]
      : state.otherAgentKeys.filter((entry) => entry !== key),
  };
  emit();
}

export function isOnlyMyAgentsEnabled(): boolean {
  return state.onlyMyAgents;
}

export function isBotMarkedOtherMember(environmentId: EnvironmentId, botId: string): boolean {
  return state.otherAgentKeys.includes(botNotificationFilterKey(environmentId, botId));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): OpenBotNotificationFilterState {
  return state;
}

export function useOpenBotNotificationFilter(): OpenBotNotificationFilterState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
