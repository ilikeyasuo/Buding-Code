import { Atom } from "effect/reactivity";

import { t3Platform } from "../../platform/native.ts";

export interface OpenBotNotificationFilterState {
  readonly onlyMyAgents: boolean;
  /** Bot keys (`${environmentId}:${botId}`) marked as belonging to another member. */
  readonly otherMemberAgentKeys: readonly string[];
  /** Bot keys (`${environmentId}:${botId}`) explicitly marked as mine (overrides hiddenAt). */
  readonly myAgentKeys: readonly string[];
}

const STORAGE_KEY = "t3code.openbot.notification-filter.v1";

export const DEFAULT_OPENBOT_NOTIFICATION_FILTER: OpenBotNotificationFilterState = {
  onlyMyAgents: false,
  otherMemberAgentKeys: [],
  myAgentKeys: [],
};

export function openbotAgentFilterKey(environmentId: string, botId: string): string {
  return `${environmentId}:${botId}`;
}

const knownHiddenAgentKeys = new Set<string>();

export function computeSuppressedOpenBotAgentKeys(
  state: OpenBotNotificationFilterState,
  hiddenKeys: ReadonlySet<string> = knownHiddenAgentKeys,
): string[] {
  if (!state.onlyMyAgents) return [];
  const myKeys = new Set(state.myAgentKeys);
  const suppressed = new Set<string>();
  for (const key of state.otherMemberAgentKeys) {
    if (!myKeys.has(key)) suppressed.add(key);
  }
  for (const key of hiddenKeys) {
    if (!myKeys.has(key)) suppressed.add(key);
  }
  return [...suppressed];
}

export function syncForegroundOpenBotNotificationFilterToNative(
  state: OpenBotNotificationFilterState,
): void {
  try {
    t3Platform().setForegroundSuppressedOpenBotAgents(
      state.onlyMyAgents,
      computeSuppressedOpenBotAgentKeys(state),
    );
  } catch {}
}

export function syncKnownHiddenOpenBotAgents(
  environmentId: string,
  hiddenBotIds: ReadonlyArray<string>,
  currentFilter?: OpenBotNotificationFilterState,
): void {
  const prefix = `${environmentId}:`;
  for (const key of knownHiddenAgentKeys) {
    if (key.startsWith(prefix)) knownHiddenAgentKeys.delete(key);
  }
  for (const botId of hiddenBotIds) {
    knownHiddenAgentKeys.add(openbotAgentFilterKey(environmentId, botId));
  }
  if (currentFilter !== undefined) {
    syncForegroundOpenBotNotificationFilterToNative(currentFilter);
  }
}

export function setKnownHiddenOpenBotAgent(
  environmentId: string,
  botId: string,
  hidden: boolean,
  currentFilter?: OpenBotNotificationFilterState,
): void {
  const key = openbotAgentFilterKey(environmentId, botId);
  if (hidden) knownHiddenAgentKeys.add(key);
  else knownHiddenAgentKeys.delete(key);
  if (currentFilter !== undefined) {
    syncForegroundOpenBotNotificationFilterToNative(currentFilter);
  }
}

export function isKnownHiddenOpenBotAgent(environmentId: string, botId: string): boolean {
  return knownHiddenAgentKeys.has(openbotAgentFilterKey(environmentId, botId));
}

export function isMyOpenBotAgent(
  state: OpenBotNotificationFilterState,
  environmentId: string,
  botId: string,
  hidden = false,
): boolean {
  const key = openbotAgentFilterKey(environmentId, botId);
  if (state.myAgentKeys.includes(key)) return true;
  if (state.otherMemberAgentKeys.includes(key)) return false;
  return !hidden;
}

export function shouldNotifyForOpenBotAgent(
  state: OpenBotNotificationFilterState,
  environmentId: string,
  botId: string,
  hidden = false,
): boolean {
  if (!state.onlyMyAgents) return true;
  return isMyOpenBotAgent(state, environmentId, botId, hidden);
}

function loadState(): OpenBotNotificationFilterState {
  try {
    const raw = t3Platform().getSecureItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OPENBOT_NOTIFICATION_FILTER;
    const parsed = JSON.parse(raw) as Partial<OpenBotNotificationFilterState>;
    const otherMemberAgentKeys = Array.isArray(parsed.otherMemberAgentKeys)
      ? parsed.otherMemberAgentKeys.filter((item): item is string => typeof item === "string")
      : [];
    const myAgentKeys = Array.isArray(parsed.myAgentKeys)
      ? parsed.myAgentKeys.filter((item): item is string => typeof item === "string")
      : [];
    return {
      onlyMyAgents: parsed.onlyMyAgents === true,
      otherMemberAgentKeys,
      myAgentKeys,
    };
  } catch {
    return DEFAULT_OPENBOT_NOTIFICATION_FILTER;
  }
}

export const openbotNotificationFilterAtom = Atom.make<OpenBotNotificationFilterState>(
  loadState(),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:openbot-notification-filter"));

type RegistryLike = {
  get: <A>(atom: Atom.Atom<A>) => A;
  set: <A>(atom: Atom.Writable<A, A>, value: A) => void;
};

function persistState(registry: RegistryLike, next: OpenBotNotificationFilterState): void {
  try {
    t3Platform().setSecureItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  registry.set(openbotNotificationFilterAtom, next);
  syncForegroundOpenBotNotificationFilterToNative(next);
}

export function setOpenBotOnlyMyAgents(registry: RegistryLike, onlyMyAgents: boolean): void {
  const current = registry.get(openbotNotificationFilterAtom);
  persistState(registry, { ...current, onlyMyAgents });
}

export function toggleOpenBotAgentOwnership(
  registry: RegistryLike,
  environmentId: string,
  botId: string,
  hidden = false,
): void {
  const current = registry.get(openbotNotificationFilterAtom);
  const key = openbotAgentFilterKey(environmentId, botId);
  const currentlyMine = isMyOpenBotAgent(current, environmentId, botId, hidden);
  const otherMemberAgentKeys = currentlyMine
    ? current.otherMemberAgentKeys.includes(key)
      ? current.otherMemberAgentKeys
      : [...current.otherMemberAgentKeys, key]
    : current.otherMemberAgentKeys.filter((entry) => entry !== key);
  const myAgentKeys = currentlyMine
    ? current.myAgentKeys.filter((entry) => entry !== key)
    : current.myAgentKeys.includes(key)
      ? current.myAgentKeys
      : [...current.myAgentKeys, key];
  persistState(registry, { ...current, otherMemberAgentKeys, myAgentKeys });
}
