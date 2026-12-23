import { Atom } from "effect/reactivity";

import { t3Platform, toArrayBuffer } from "../../platform/native.ts";
import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hasOpenBotUnlockMethod,
  hashLegacyFnv1aPin,
  hashOpenBotPinWithCrypto,
  isLegacyOpenBotPinHash,
  isOpenBotScopeLocked,
  isOpenBotScopeProtected,
  openbotPinBlockedUntil,
  requiresOpenBotReauthForConfigChange,
  requiresOpenBotReauthForPinChange,
  shouldLockAfterAway,
  verifyOpenBotPinHashWithCrypto,
  type OpenBotAppLockConfig,
  type OpenBotAppLockState,
  type OpenBotBiometricOutcome,
  type OpenBotBiometricType,
  type OpenBotLockScope,
  type OpenBotPinAttempts,
  type PinCryptoAdapter,
} from "./openbotAppLock.logic.ts";

export {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hasOpenBotUnlockMethod,
  hashLegacyFnv1aPin,
  isLegacyOpenBotPinHash,
  isOpenBotScopeLocked,
  isOpenBotScopeProtected,
  openbotPinBlockedUntil,
  requiresOpenBotReauthForConfigChange,
  requiresOpenBotReauthForPinChange,
  shouldLockAfterAway,
  type OpenBotAppLockConfig,
  type OpenBotAppLockState,
  type OpenBotBiometricOutcome,
  type OpenBotBiometricType,
  type OpenBotLockScope,
  type OpenBotPinAttempts,
  type PinCryptoAdapter,
};

const STORAGE_KEY = "t3code.openbot.app-lock.config.v1";
const ATTEMPTS_KEY = "t3code.openbot.app-lock.attempts.v1";

const nativePinCrypto: PinCryptoAdapter = {
  randomBytes: (length) => new Uint8Array(t3Platform().randomBytes(length)),
  sha256: (bytes) => new Uint8Array(t3Platform().digest("SHA-256", toArrayBuffer(bytes))),
  pbkdf2Sha256: (password, saltHex, iterations) =>
    new Uint8Array(t3Platform().pbkdf2Sha256(password, saltHex, iterations)),
};

/** 30,000-round PBKDF2-HMAC-SHA256 PIN digest (`pbkdf2:v3:30000:<saltHex>:<digestHex>`). */
export function hashOpenBotPin(
  pin: string,
  cryptoAdapter: PinCryptoAdapter = nativePinCrypto,
): string {
  return hashOpenBotPinWithCrypto(pin, cryptoAdapter);
}

export function verifyOpenBotPinHash(
  pin: string,
  storedHash: string,
  cryptoAdapter: PinCryptoAdapter = nativePinCrypto,
): { readonly valid: boolean; readonly needsMigration: boolean } {
  return verifyOpenBotPinHashWithCrypto(pin, storedHash, cryptoAdapter);
}

export function syncOpenBotPrivacyCurtain(config: OpenBotAppLockConfig): void {
  try {
    t3Platform().setPrivacyCurtainEnabled(
      config.enabled && hasOpenBotUnlockMethod(config) && config.privacyCurtain,
    );
  } catch {}
}

export function getOpenBotBiometricType(): OpenBotBiometricType {
  try {
    const raw = t3Platform().getBiometricType();
    if (
      raw === "faceId" ||
      raw === "touchId" ||
      raw === "biometric" ||
      raw === "passcode" ||
      raw === "none"
    ) {
      return raw;
    }
    return "none";
  } catch {
    return "none";
  }
}

function loadConfig(): OpenBotAppLockConfig {
  try {
    const raw = t3Platform().getSecureItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OPENBOT_LOCK_CONFIG;
    const parsed = JSON.parse(raw) as Partial<OpenBotAppLockConfig>;
    const pinHash = typeof parsed.pinHash === "string" ? parsed.pinHash : null;
    const biometricEnabled = parsed.biometricEnabled === true;
    const config: OpenBotAppLockConfig = {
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
      privacyCurtain: parsed.privacyCurtain !== false,
      protectApp: parsed.protectApp === true,
      protectVault: parsed.protectVault !== false,
      protectRemoteDesktop: parsed.protectRemoteDesktop !== false,
      protectHub: parsed.protectHub === true,
      lockAfterMs:
        typeof parsed.lockAfterMs === "number" && parsed.lockAfterMs >= 0
          ? parsed.lockAfterMs
          : DEFAULT_OPENBOT_LOCK_CONFIG.lockAfterMs,
      lockWithPhone: parsed.lockWithPhone !== false,
    };
    syncOpenBotPrivacyCurtain(config);
    return config;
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
    t3Platform().setSecureItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {}
  syncOpenBotPrivacyCurtain(normalized);
  const current = registry.get(openbotAppLockAtom);
  registry.set(openbotAppLockAtom, {
    ...current,
    config: normalized,
    unlockedAt: normalized.enabled ? Date.now() : null,
  });
}

export function lockOpenBotNow(registry: RegistryLike): void {
  const current = registry.get(openbotAppLockAtom);
  registry.set(openbotAppLockAtom, { ...current, unlockedAt: null });
}

export function lockOpenBotIfAwayTooLong(
  registry: RegistryLike,
  awayDurationMs: number | undefined,
  phoneLocked = false,
): void {
  const current = registry.get(openbotAppLockAtom);
  if (shouldLockAfterAway(current, awayDurationMs, phoneLocked)) {
    lockOpenBotNow(registry);
  }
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

export async function authenticateOpenBotBiometric(
  reason: string,
): Promise<OpenBotBiometricOutcome> {
  try {
    const result = await t3Platform().authenticateBiometric(reason);
    if (
      result === "authenticated" ||
      result === "cancelled" ||
      result === "failed" ||
      result === "unavailable"
    ) {
      return result;
    }
    return "failed";
  } catch {
    return "unavailable";
  }
}

export async function unlockOpenBotWithBiometric(
  registry: RegistryLike,
  reason: string,
): Promise<OpenBotBiometricOutcome> {
  const outcome = await authenticateOpenBotBiometric(reason);
  if (outcome === "authenticated") {
    markOpenBotUnlocked(registry);
  }
  return outcome;
}

export function verifyOpenBotPin(
  registry: RegistryLike,
  pin: string,
  now = Date.now(),
  cryptoAdapter: PinCryptoAdapter = nativePinCrypto,
): "unlocked" | "wrong" | "blocked" {
  const current = registry.get(openbotAppLockAtom);
  if (openbotPinBlockedUntil(current.attempts, now) !== null) return "blocked";
  if (current.config.pinHash !== null) {
    const checked = verifyOpenBotPinHash(pin, current.config.pinHash, cryptoAdapter);
    if (checked.valid) {
      if (checked.needsMigration) {
        const migratedConfig: OpenBotAppLockConfig = {
          ...current.config,
          pinHash: hashOpenBotPin(pin, cryptoAdapter),
        };
        persistOpenBotLockConfig(registry, migratedConfig);
      }
      markOpenBotUnlocked(registry);
      return "unlocked";
    }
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
