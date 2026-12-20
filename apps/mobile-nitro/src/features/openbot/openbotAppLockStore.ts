import { Atom } from "effect/reactivity";

import { t3Platform } from "../../platform/native.ts";

export type OpenBotLockScope = "vault" | "remoteDesktop" | "hub";

export interface OpenBotAppLockConfig {
  readonly enabled: boolean;
  readonly pinHash: string | null;
  readonly pinLength?: number | null;
  readonly protectVault: boolean;
  readonly protectRemoteDesktop: boolean;
  readonly protectHub: boolean;
  readonly lockAfterMs: number;
}

export interface OpenBotPinAttempts {
  readonly failures: number;
  readonly lastFailureAt: number;
}

export interface OpenBotAppLockState {
  readonly config: OpenBotAppLockConfig;
  readonly attempts: OpenBotPinAttempts;
  readonly unlockedAt: number | null;
}

const STORAGE_KEY = "t3code.openbot.app-lock.config.v1";
const ATTEMPTS_KEY = "t3code.openbot.app-lock.attempts.v1";
const FREE_FAILURES = 4;
const FAILURE_DELAYS_MS = [30_000, 60_000, 300_000, 900_000, 3_600_000] as const;

export const DEFAULT_OPENBOT_LOCK_CONFIG: OpenBotAppLockConfig = {
  enabled: false,
  pinHash: null,
  pinLength: null,
  protectVault: true,
  protectRemoteDesktop: true,
  protectHub: false,
  lockAfterMs: 5 * 60_000,
};

/** FNV-1a 64-bit salted PIN digest so the raw PIN is never stored on disk. */
export function hashOpenBotPin(pin: string): string {
  const input = `t3code:openbot-lock:v1:${pin.trim()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function openbotPinBlockedUntil(
  attempts: OpenBotPinAttempts,
  now = Date.now(),
): number | null {
  if (attempts.failures <= FREE_FAILURES) return null;
  const delay =
    FAILURE_DELAYS_MS[
      Math.min(attempts.failures - FREE_FAILURES - 1, FAILURE_DELAYS_MS.length - 1)
    ] ?? FAILURE_DELAYS_MS[4];
  const until = attempts.lastFailureAt + delay;
  return until > now ? until : null;
}

function loadConfig(): OpenBotAppLockConfig {
  try {
    const raw = t3Platform().getSecureItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OPENBOT_LOCK_CONFIG;
    const parsed = JSON.parse(raw) as Partial<OpenBotAppLockConfig>;
    return {
      enabled: parsed.enabled === true && typeof parsed.pinHash === "string",
      pinHash: typeof parsed.pinHash === "string" ? parsed.pinHash : null,
      pinLength:
        typeof parsed.pinLength === "number" &&
        Number.isInteger(parsed.pinLength) &&
        parsed.pinLength >= 4 &&
        parsed.pinLength <= 6
          ? parsed.pinLength
          : null,
      protectVault: parsed.protectVault !== false,
      protectRemoteDesktop: parsed.protectRemoteDesktop !== false,
      protectHub: parsed.protectHub === true,
      lockAfterMs:
        typeof parsed.lockAfterMs === "number" && parsed.lockAfterMs >= 0
          ? parsed.lockAfterMs
          : DEFAULT_OPENBOT_LOCK_CONFIG.lockAfterMs,
    };
  } catch {
    return DEFAULT_OPENBOT_LOCK_CONFIG;
  }
}

function loadAttempts(): OpenBotPinAttempts {
  try {
    const raw = t3Platform().getSecureItem(ATTEMPTS_KEY);
    if (!raw) return { failures: 0, lastFailureAt: 0 };
    const parsed = JSON.parse(raw) as Partial<OpenBotPinAttempts>;
    return {
      failures: typeof parsed.failures === "number" ? parsed.failures : 0,
      lastFailureAt: typeof parsed.lastFailureAt === "number" ? parsed.lastFailureAt : 0,
    };
  } catch {
    return { failures: 0, lastFailureAt: 0 };
  }
}

export const openbotAppLockAtom = Atom.make<OpenBotAppLockState>({
  config: loadConfig(),
  attempts: loadAttempts(),
  unlockedAt: null,
}).pipe(Atom.keepAlive, Atom.withLabel("nitro:openbot-app-lock"));

export function isOpenBotScopeProtected(
  config: OpenBotAppLockConfig,
  scope: OpenBotLockScope,
): boolean {
  if (!config.enabled || !config.pinHash) return false;
  switch (scope) {
    case "vault":
      return config.protectVault;
    case "remoteDesktop":
      return config.protectRemoteDesktop;
    case "hub":
      return config.protectHub;
  }
}

export function isOpenBotScopeLocked(
  state: OpenBotAppLockState,
  scope: OpenBotLockScope,
  now = Date.now(),
): boolean {
  if (!isOpenBotScopeProtected(state.config, scope)) return false;
  if (state.unlockedAt === null) return true;
  if (state.config.lockAfterMs === 0) return false;
  return now - state.unlockedAt >= state.config.lockAfterMs;
}

type RegistryLike = {
  get: <A>(atom: Atom.Atom<A>) => A;
  set: <A>(atom: Atom.Writable<A, A>, value: A) => void;
};

export function persistOpenBotLockConfig(registry: RegistryLike, next: OpenBotAppLockConfig): void {
  try {
    t3Platform().setSecureItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  const current = registry.get(openbotAppLockAtom);
  registry.set(openbotAppLockAtom, {
    ...current,
    config: next,
    unlockedAt: next.enabled ? Date.now() : null,
  });
}

export function lockOpenBotNow(registry: RegistryLike): void {
  const current = registry.get(openbotAppLockAtom);
  registry.set(openbotAppLockAtom, { ...current, unlockedAt: null });
}

export function markOpenBotUnlocked(registry: RegistryLike): void {
  const current = registry.get(openbotAppLockAtom);
  const cleared: OpenBotPinAttempts = { failures: 0, lastFailureAt: 0 };
  try {
    t3Platform().setSecureItem(ATTEMPTS_KEY, JSON.stringify(cleared));
  } catch {}
  registry.set(openbotAppLockAtom, {
    ...current,
    attempts: cleared,
    unlockedAt: Date.now(),
  });
}

export function verifyOpenBotPin(
  registry: RegistryLike,
  pin: string,
  now = Date.now(),
): "unlocked" | "wrong" | "blocked" {
  const current = registry.get(openbotAppLockAtom);
  if (openbotPinBlockedUntil(current.attempts, now) !== null) return "blocked";
  if (current.config.pinHash !== null && hashOpenBotPin(pin) === current.config.pinHash) {
    markOpenBotUnlocked(registry);
    return "unlocked";
  }
  const nextAttempts: OpenBotPinAttempts = {
    failures: current.attempts.failures + 1,
    lastFailureAt: now,
  };
  try {
    t3Platform().setSecureItem(ATTEMPTS_KEY, JSON.stringify(nextAttempts));
  } catch {}
  registry.set(openbotAppLockAtom, { ...current, attempts: nextAttempts });
  return openbotPinBlockedUntil(nextAttempts, now) !== null ? "blocked" : "wrong";
}
