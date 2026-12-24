import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule, type NativeModule } from "expo";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  DEFAULT_PBKDF2_ITERATIONS,
  DEFAULT_SHA256_ITERATIONS,
  formatPbkdf2PinHash,
  hasOpenBotUnlockMethod,
  hashOpenBotPinWithSalt,
  openbotPinBlockedUntil,
  parsePbkdf2PinHash,
  timingSafeEqualString,
  verifyOpenBotPinHashSync,
  type OpenBotAppLockConfig,
  type OpenBotAppLockState,
  type OpenBotPinAttempts,
} from "./openbotAppLockLogic";

export * from "./openbotAppLockLogic";

const STORAGE_KEY = "t3code.openbot.app-lock.config.v1";
const ATTEMPTS_KEY = "t3code.openbot.app-lock.attempts.v1";
const STORE_OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export type OpenBotBiometricKind = "faceId" | "touchId" | "opticId" | "phone" | "none";

interface NativeAwayState {
  readonly awayMs: number | null;
  readonly phoneLocked: boolean;
}

interface NativeBiometricStatus {
  readonly available: boolean;
  readonly kind: OpenBotBiometricKind;
}

interface NativeBiometricOutcome {
  readonly success: boolean;
  readonly reason?: string | null;
}

declare class OpenBotAppLockNativeModule extends NativeModule {
  configure(enabled: boolean, watchPhoneLock: boolean): Promise<void>;
  setSecureScreen(secure: boolean): Promise<void>;
  takeAway(): Promise<NativeAwayState>;
  derivePin(pin: string, saltHex: string, iterations: number): Promise<string>;
  getBiometricStatus(): Promise<NativeBiometricStatus>;
  authenticate(promptMessage: string, cancelLabel: string): Promise<NativeBiometricOutcome>;
}

const nativeAppLock = requireOptionalNativeModule<OpenBotAppLockNativeModule>("OpenBotAppLock");

function randomSaltHex(): string {
  const bytes = Crypto.getRandomBytes(16);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function loadConfig(): OpenBotAppLockConfig {
  try {
    const raw = SecureStore.getItem(STORAGE_KEY, STORE_OPTIONS);
    if (!raw) return DEFAULT_OPENBOT_LOCK_CONFIG;
    const parsed = JSON.parse(raw) as Partial<OpenBotAppLockConfig>;
    const pinHash = typeof parsed.pinHash === "string" ? parsed.pinHash : null;
    const biometricEnabled =
      parsed.biometricEnabled === true || (parsed.biometricEnabled !== false && pinHash !== null);
    return {
      enabled: parsed.enabled === true && (pinHash !== null || biometricEnabled),
      pinHash,
      pinLength:
        typeof parsed.pinLength === "number" &&
        Number.isInteger(parsed.pinLength) &&
        parsed.pinLength >= 4 &&
        parsed.pinLength <= 6
          ? parsed.pinLength
          : null,
      biometricEnabled,
      protectApp: parsed.protectApp === true,
      privacyCurtain: parsed.privacyCurtain !== false,
      protectVault: parsed.protectVault !== false,
      protectRemoteDesktop: parsed.protectRemoteDesktop !== false,
      protectHub: parsed.protectHub === true,
      lockAfterMs:
        typeof parsed.lockAfterMs === "number" && parsed.lockAfterMs >= 0
          ? parsed.lockAfterMs
          : DEFAULT_OPENBOT_LOCK_CONFIG.lockAfterMs,
      lockWithPhone: parsed.lockWithPhone !== false,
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

export async function createSaltedPinHashAsync(pin: string): Promise<string> {
  const clean = pin.trim();
  const saltHex = randomSaltHex();
  if (nativeAppLock?.derivePin) {
    try {
      const derived = await nativeAppLock.derivePin(clean, saltHex, DEFAULT_PBKDF2_ITERATIONS);
      return formatPbkdf2PinHash(saltHex, derived, DEFAULT_PBKDF2_ITERATIONS);
    } catch {
      // Fall through to salted SHA-256 below.
    }
  }
  return hashOpenBotPinWithSalt(clean, saltHex, DEFAULT_SHA256_ITERATIONS);
}

export async function getOpenBotBiometricStatus(): Promise<NativeBiometricStatus> {
  if (nativeAppLock?.getBiometricStatus) {
    try {
      return await nativeAppLock.getBiometricStatus();
    } catch {
      return { available: false, kind: "none" };
    }
  }
  return { available: false, kind: "none" };
}

export async function isOpenBotBiometricAvailable(): Promise<boolean> {
  const status = await getOpenBotBiometricStatus();
  return status.available;
}

export async function authenticateOpenBotBiometric(
  promptMessage: string,
  cancelLabel: string,
): Promise<boolean> {
  if (!nativeAppLock?.authenticate) return false;
  try {
    const outcome = await nativeAppLock.authenticate(promptMessage, cancelLabel);
    return outcome.success === true;
  } catch {
    return false;
  }
}

export async function configureOpenBotNativeAppLock(
  enabled: boolean,
  watchPhoneLock: boolean,
): Promise<void> {
  if (!nativeAppLock?.configure) return;
  try {
    await nativeAppLock.configure(enabled, watchPhoneLock);
  } catch {}
}

export async function setOpenBotSecureScreen(secure: boolean): Promise<void> {
  if (!nativeAppLock?.setSecureScreen) return;
  try {
    await nativeAppLock.setSecureScreen(secure);
  } catch {}
}

export async function takeOpenBotAwayState(): Promise<NativeAwayState | null> {
  if (!nativeAppLock?.takeAway) return null;
  try {
    return await nativeAppLock.takeAway();
  } catch {
    return null;
  }
}

type RegistryLike = {
  get: <A>(atom: Atom.Atom<A>) => A;
  set: <A>(atom: Atom.Writable<A, A>, value: A) => void;
};

export function persistOpenBotLockConfig(registry: RegistryLike, next: OpenBotAppLockConfig): void {
  const normalized: OpenBotAppLockConfig = {
    ...next,
    enabled: next.enabled && hasOpenBotUnlockMethod(next),
  };
  try {
    SecureStore.setItem(STORAGE_KEY, JSON.stringify(normalized), STORE_OPTIONS);
  } catch {}
  const current = registry.get(openbotAppLockAtom);
  registry.set(openbotAppLockAtom, {
    ...current,
    config: normalized,
    unlockedAt: normalized.enabled ? Date.now() : null,
  });
  void configureOpenBotNativeAppLock(
    normalized.enabled,
    normalized.enabled && normalized.lockWithPhone !== false,
  );
  void setOpenBotSecureScreen(
    normalized.enabled && (normalized.protectApp || normalized.privacyCurtain),
  );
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

function recordFailedPinAttempt(
  registry: RegistryLike,
  current: OpenBotAppLockState,
  now: number,
): "wrong" | "blocked" {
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

export async function verifyOpenBotPinAsync(
  registry: RegistryLike,
  pin: string,
  now = Date.now(),
): Promise<"unlocked" | "wrong" | "blocked"> {
  const current = registry.get(openbotAppLockAtom);
  if (openbotPinBlockedUntil(current.attempts, now) !== null) return "blocked";
  const storedHash = current.config.pinHash;
  if (!storedHash) return "wrong";

  const pbkdf2 = parsePbkdf2PinHash(storedHash);
  if (pbkdf2) {
    if (nativeAppLock?.derivePin) {
      try {
        const derived = await nativeAppLock.derivePin(
          pin.trim(),
          pbkdf2.saltHex,
          pbkdf2.iterations,
        );
        if (timingSafeEqualString(derived, pbkdf2.digestHex)) {
          markOpenBotUnlocked(registry);
          return "unlocked";
        }
      } catch {
        // Treat derivation error as wrong attempt without unlocking.
      }
    }
    return recordFailedPinAttempt(registry, current, now);
  }

  const syncResult = verifyOpenBotPinHashSync(pin, storedHash);
  if (syncResult.matched) {
    if (syncResult.needsMigration) {
      const upgradedHash = await createSaltedPinHashAsync(pin);
      const upgradedConfig: OpenBotAppLockConfig = {
        ...current.config,
        pinHash: upgradedHash,
        pinLength: pin.trim().length,
      };
      try {
        SecureStore.setItem(STORAGE_KEY, JSON.stringify(upgradedConfig), STORE_OPTIONS);
      } catch {}
      registry.set(openbotAppLockAtom, { ...current, config: upgradedConfig });
    }
    markOpenBotUnlocked(registry);
    return "unlocked";
  }

  return recordFailedPinAttempt(registry, current, now);
}

/** Synchronous compatibility helper for tests and callers without PBKDF2 native hashes. */
export function verifyOpenBotPin(
  registry: RegistryLike,
  pin: string,
  now = Date.now(),
): "unlocked" | "wrong" | "blocked" {
  const current = registry.get(openbotAppLockAtom);
  if (openbotPinBlockedUntil(current.attempts, now) !== null) return "blocked";
  const storedHash = current.config.pinHash;
  if (storedHash) {
    const syncResult = verifyOpenBotPinHashSync(pin, storedHash);
    if (syncResult.matched) {
      if (syncResult.needsMigration) {
        const upgradedHash = hashOpenBotPinWithSalt(
          pin,
          randomSaltHex(),
          DEFAULT_SHA256_ITERATIONS,
        );
        const upgradedConfig: OpenBotAppLockConfig = {
          ...current.config,
          pinHash: upgradedHash,
          pinLength: pin.trim().length,
        };
        try {
          SecureStore.setItem(STORAGE_KEY, JSON.stringify(upgradedConfig), STORE_OPTIONS);
        } catch {}
        registry.set(openbotAppLockAtom, { ...current, config: upgradedConfig });
      }
      markOpenBotUnlocked(registry);
      return "unlocked";
    }
  }
  return recordFailedPinAttempt(registry, current, now);
}
