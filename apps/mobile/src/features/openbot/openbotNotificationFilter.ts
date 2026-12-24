import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";

export interface OpenBotNotificationFilterState {
  readonly onlyMyAgents: boolean;
  readonly otherAgentKeys: ReadonlyArray<string>;
  readonly myAgentKeys: ReadonlyArray<string>;
}

const STORAGE_KEY = "t3code.openbot.notification-filter.v1";

const DEFAULT_STATE: OpenBotNotificationFilterState = {
  onlyMyAgents: false,
  otherAgentKeys: [],
  myAgentKeys: [],
};

interface SecureStoreLike {
  readonly WHEN_UNLOCKED_THIS_DEVICE_ONLY?: unknown;
  readonly getItem?: (key: string, options?: Record<string, unknown>) => string | null;
  readonly setItem?: (key: string, value: string, options?: Record<string, unknown>) => void;
}

function loadSecureStore(): SecureStoreLike | null {
  try {
    const moduleName = "expo-secure-store";
    const req = (globalThis as { require?: (name: string) => unknown }).require;
    if (typeof req !== "function") return null;
    const loaded = req(moduleName) as SecureStoreLike | undefined;
    return loaded && typeof loaded.getItem === "function" && typeof loaded.setItem === "function"
      ? loaded
      : null;
  } catch {
    return null;
  }
}

function loadPersistedState(): OpenBotNotificationFilterState {
  try {
    const store = loadSecureStore();
    if (!store?.getItem) return DEFAULT_STATE;
    const options =
      store.WHEN_UNLOCKED_THIS_DEVICE_ONLY !== undefined
        ? { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
        : undefined;
    const raw = store.getItem(STORAGE_KEY, options);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<OpenBotNotificationFilterState>;
    const otherAgentKeys = Array.isArray(parsed.otherAgentKeys)
      ? parsed.otherAgentKeys.filter((item): item is string => typeof item === "string")
      : [];
    const myAgentKeys = Array.isArray(parsed.myAgentKeys)
      ? parsed.myAgentKeys.filter((item): item is string => typeof item === "string")
      : [];
    return {
      onlyMyAgents: parsed.onlyMyAgents === true,
      otherAgentKeys,
      myAgentKeys,
    };
  } catch {
    return DEFAULT_STATE;
  }
}

function persistState(next: OpenBotNotificationFilterState): void {
  try {
    const store = loadSecureStore();
    if (store?.setItem) {
      const options =
        store.WHEN_UNLOCKED_THIS_DEVICE_ONLY !== undefined
          ? { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
          : undefined;
      store.setItem(STORAGE_KEY, JSON.stringify(next), options);
    }
  } catch {}
  appAtomRegistry.set(openbotNotificationFilterAtom, next);
}

export const openbotNotificationFilterAtom = Atom.make<OpenBotNotificationFilterState>(
  loadPersistedState(),
).pipe(Atom.keepAlive, Atom.withLabel("mobile:openbot-notification-filter"));

export function botNotificationFilterKey(environmentId: string, botId: string): string {
  return `${environmentId}:${botId}`;
}

export function setOnlyMyAgents(enabled: boolean): void {
  const current = appAtomRegistry.get(openbotNotificationFilterAtom);
  if (current.onlyMyAgents === enabled) return;
  persistState({ ...current, onlyMyAgents: enabled });
}

export function setBotMarkedOtherMember(
  environmentId: string,
  botId: string,
  isOther: boolean,
): void {
  const current = appAtomRegistry.get(openbotNotificationFilterAtom);
  const key = botNotificationFilterKey(environmentId, botId);
  const nextOther = isOther
    ? current.otherAgentKeys.includes(key)
      ? current.otherAgentKeys
      : [...current.otherAgentKeys, key]
    : current.otherAgentKeys.filter((entry) => entry !== key);
  const nextMine = isOther
    ? current.myAgentKeys.filter((entry) => entry !== key)
    : current.myAgentKeys.includes(key)
      ? current.myAgentKeys
      : [...current.myAgentKeys, key];
  persistState({
    ...current,
    otherAgentKeys: nextOther,
    myAgentKeys: nextMine,
  });
}

const knownHiddenAgentKeys = new Set<string>();

export function syncKnownHiddenOpenBotAgents(
  environmentId: string,
  hiddenBotIds: ReadonlyArray<string>,
): void {
  const prefix = `${environmentId}:`;
  for (const key of knownHiddenAgentKeys) {
    if (key.startsWith(prefix)) knownHiddenAgentKeys.delete(key);
  }
  for (const botId of hiddenBotIds) {
    knownHiddenAgentKeys.add(botNotificationFilterKey(environmentId, botId));
  }
}

export function setKnownHiddenOpenBotAgent(
  environmentId: string,
  botId: string,
  hidden: boolean,
): void {
  const key = botNotificationFilterKey(environmentId, botId);
  if (hidden) knownHiddenAgentKeys.add(key);
  else knownHiddenAgentKeys.delete(key);
}

export function isKnownHiddenOpenBotAgent(environmentId: string, botId: string): boolean {
  return knownHiddenAgentKeys.has(botNotificationFilterKey(environmentId, botId));
}

export function isBotMarkedOtherMember(
  environmentId: string,
  botId: string,
  hidden = false,
  filterState: OpenBotNotificationFilterState = appAtomRegistry.get(openbotNotificationFilterAtom),
): boolean {
  const key = botNotificationFilterKey(environmentId, botId);
  if (filterState.myAgentKeys.includes(key)) return false;
  if (filterState.otherAgentKeys.includes(key)) return true;
  return hidden;
}

export function shouldNotifyForOpenBotAgent(
  environmentId: string,
  botId: string,
  hidden = false,
  filterState: OpenBotNotificationFilterState = appAtomRegistry.get(openbotNotificationFilterAtom),
): boolean {
  if (!filterState.onlyMyAgents) return true;
  return !isBotMarkedOtherMember(environmentId, botId, hidden, filterState);
}

export function useOpenBotNotificationFilter(): OpenBotNotificationFilterState {
  return useAtomValue(openbotNotificationFilterAtom);
}
