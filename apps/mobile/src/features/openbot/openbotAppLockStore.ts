import { Atom } from "effect/reactivity";
import * as SecureStore from "expo-secure-store";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hashOpenBotPin,
  openbotPinBlockedUntil,
  type OpenBotAppLockConfig,
  type OpenBotAppLockState,
  type OpenBotPinAttempts,
} from "./openbotAppLockLogic";

export * from "./openbotAppLockLogic";

const STORAGE_KEY = "t3code.openbot.app-lock.config.v1";
const ATTEMPTS_KEY = "t3code.openbot.app-lock.attempts.v1";
const STORE_OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

function loadConfig(): OpenBotAppLockConfig {
  try {
    const raw = SecureStore.getItem(STORAGE_KEY, STORE_OPTIONS);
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
      biometricEnabled: parsed.biometricEnabled !== false,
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
    const raw = SecureStore.getItem(ATTEMPTS_KEY, STORE_OPTIONS);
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
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:openbot-app-lock"));

interface ExpoLocalAuthModule {
  hasHardwareAsync?: () => Promise<boolean>;
  isEnrolledAsync?: () => Promise<boolean>;
  authenticateAsync?: (options: {
    promptMessage: string;
    cancelLabel?: string;
    disableDeviceFallback?: boolean;
  }) => Promise<{ success: boolean }>;
}

function loadOptionalLocalAuth(): ExpoLocalAuthModule | null {
  try {
    const moduleName = "expo-local-authentication";
    // Avoid static bundler resolution when expo-local-authentication is not installed.
    const req = (globalThis as { require?: (name: string) => unknown }).require;
    if (typeof req !== "function") return null;
    const loaded = req(moduleName) as ExpoLocalAuthModule | undefined;
    return loaded && typeof loaded.authenticateAsync === "function" ? loaded : null;
  } catch {
    return null;
  }
}

export async function isOpenBotBiometricAvailable(): Promise<boolean> {
  const localAuth = loadOptionalLocalAuth();
  if (!localAuth?.hasHardwareAsync || !localAuth.isEnrolledAsync) return false;
  try {
    const [hardware, enrolled] = await Promise.all([
      localAuth.hasHardwareAsync(),
      localAuth.isEnrolledAsync(),
    ]);
    return hardware && enrolled;
  } catch {
    return false;
  }
}

export async function authenticateOpenBotBiometric(
  promptMessage: string,
  cancelLabel: string,
): Promise<boolean> {
  const localAuth = loadOptionalLocalAuth();
  if (!localAuth?.authenticateAsync) return false;
  try {
    const result = await localAuth.authenticateAsync({
      promptMessage,
      cancelLabel,
      disableDeviceFallback: false,
    });
    return result.success === true;
  } catch {
    return false;
  }
}

type RegistryLike = {
  get: <A>(atom: Atom.Atom<A>) => A;
  set: <A>(atom: Atom.Writable<A, A>, value: A) => void;
};

export function persistOpenBotLockConfig(registry: RegistryLike, next: OpenBotAppLockConfig): void {
  try {
    SecureStore.setItem(STORAGE_KEY, JSON.stringify(next), STORE_OPTIONS);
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
    SecureStore.setItem(ATTEMPTS_KEY, JSON.stringify(cleared), STORE_OPTIONS);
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
    SecureStore.setItem(ATTEMPTS_KEY, JSON.stringify(nextAttempts), STORE_OPTIONS);
  } catch {}
  registry.set(openbotAppLockAtom, { ...current, attempts: nextAttempts });
  return openbotPinBlockedUntil(nextAttempts, now) !== null ? "blocked" : "wrong";
}
