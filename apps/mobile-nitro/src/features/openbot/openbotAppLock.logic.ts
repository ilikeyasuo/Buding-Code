export type OpenBotLockScope = "app" | "vault" | "remoteDesktop" | "hub";
export type OpenBotBiometricType = "faceId" | "touchId" | "biometric" | "passcode" | "none";
export type OpenBotBiometricOutcome = "authenticated" | "cancelled" | "failed" | "unavailable";

export interface OpenBotAppLockConfig {
  readonly enabled: boolean;
  readonly pinHash: string | null;
  readonly pinLength?: number | null;
  readonly biometricEnabled: boolean;
  readonly privacyCurtain: boolean;
  readonly protectApp: boolean;
  readonly protectVault: boolean;
  readonly protectRemoteDesktop: boolean;
  readonly protectHub: boolean;
  readonly lockAfterMs: number;
  readonly lockWithPhone?: boolean;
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

export interface PinCryptoAdapter {
  readonly randomBytes: (length: number) => Uint8Array;
  readonly sha256: (bytes: Uint8Array) => Uint8Array;
  readonly pbkdf2Sha256?: (password: string, saltHex: string, iterations: number) => Uint8Array;
}

const FREE_FAILURES = 4;
const FAILURE_DELAYS_MS = [30_000, 60_000, 300_000, 900_000, 3_600_000] as const;
const SHA256_PREFIX = "sha256:v2:";
const SHA256_ITERATIONS = 1_000;
const PBKDF2_PREFIX = "pbkdf2:v3:";
export const DEFAULT_PBKDF2_ITERATIONS = 30_000;
const SALT_BYTES = 16;

export const DEFAULT_OPENBOT_LOCK_CONFIG: OpenBotAppLockConfig = {
  enabled: false,
  pinHash: null,
  pinLength: null,
  biometricEnabled: false,
  privacyCurtain: true,
  protectApp: false,
  protectVault: true,
  protectRemoteDesktop: true,
  protectHub: false,
  lockAfterMs: 5 * 60_000,
  lockWithPhone: true,
};

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function hmacSha256(
  key: Uint8Array,
  message: Uint8Array,
  sha256: (b: Uint8Array) => Uint8Array,
): Uint8Array {
  const blockSize = 64;
  const keyBlock = new Uint8Array(blockSize);
  keyBlock.set(key.length > blockSize ? sha256(key) : key, 0);
  const oPad = new Uint8Array(blockSize + 32);
  const iPad = new Uint8Array(blockSize + message.length);
  for (let i = 0; i < blockSize; i++) {
    oPad[i] = keyBlock[i]! ^ 0x5c;
    iPad[i] = keyBlock[i]! ^ 0x36;
  }
  iPad.set(message, blockSize);
  const inner = sha256(iPad);
  oPad.set(inner, blockSize);
  return sha256(oPad);
}

function derivePbkdf2Sha256Hex(
  pin: string,
  saltHex: string,
  iterations: number,
  cryptoAdapter: PinCryptoAdapter,
): string | null {
  const cleanPin = pin.trim();
  if (cryptoAdapter.pbkdf2Sha256) {
    return bytesToHex(cryptoAdapter.pbkdf2Sha256(cleanPin, saltHex, iterations));
  }
  const salt = hexToBytes(saltHex);
  if (!salt) return null;
  const passwordBytes = utf8Bytes(cleanPin);
  const block1 = new Uint8Array(salt.length + 4);
  block1.set(salt, 0);
  block1[salt.length + 3] = 1;
  let u = hmacSha256(passwordBytes, block1, cryptoAdapter.sha256);
  const out = new Uint8Array(u);
  for (let round = 1; round < iterations; round++) {
    u = hmacSha256(passwordBytes, u, cryptoAdapter.sha256);
    for (let i = 0; i < out.length; i++) {
      out[i] = out[i]! ^ u[i]!;
    }
  }
  return bytesToHex(out);
}

function deriveSaltedSha256Hex(
  pin: string,
  salt: Uint8Array,
  cryptoAdapter: PinCryptoAdapter,
): string {
  const payload = utf8Bytes(`t3code:openbot-lock:v2:${pin.trim()}`);
  const state = new Uint8Array(salt.length + payload.length);
  state.set(salt, 0);
  state.set(payload, salt.length);
  let digest = cryptoAdapter.sha256(state);
  for (let round = 1; round < SHA256_ITERATIONS; round++) {
    const nextInput = new Uint8Array(digest.length + salt.length + payload.length);
    nextInput.set(digest, 0);
    nextInput.set(salt, digest.length);
    nextInput.set(payload, digest.length + salt.length);
    digest = cryptoAdapter.sha256(nextInput);
  }
  return bytesToHex(digest);
}

/** Legacy FNV-1a 64-bit hash kept strictly for one-time migration of existing stored PINs. */
export function hashLegacyFnv1aPin(pin: string): string {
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

/** Legacy v2 salted SHA-256 hash retained for testing transparent migration to PBKDF2 v3. */
export function hashLegacySha256PinWithCrypto(
  pin: string,
  cryptoAdapter: PinCryptoAdapter,
): string {
  const salt = cryptoAdapter.randomBytes(SALT_BYTES);
  const digestHex = deriveSaltedSha256Hex(pin, salt, cryptoAdapter);
  return `${SHA256_PREFIX}${bytesToHex(salt)}:${digestHex}`;
}

/** 30,000-round PBKDF2-HMAC-SHA256 PIN digest (`pbkdf2:v3:<iterations>:<saltHex>:<digestHex>`). */
export function hashOpenBotPinWithCrypto(
  pin: string,
  cryptoAdapter: PinCryptoAdapter,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): string {
  const saltHex = bytesToHex(cryptoAdapter.randomBytes(SALT_BYTES));
  const safeIterations = Math.max(1, Math.floor(iterations));
  const digestHex = derivePbkdf2Sha256Hex(pin, saltHex, safeIterations, cryptoAdapter);
  if (!digestHex) {
    return hashLegacySha256PinWithCrypto(pin, cryptoAdapter);
  }
  return `${PBKDF2_PREFIX}${safeIterations}:${saltHex}:${digestHex}`;
}

export function isLegacyOpenBotPinHash(storedHash: string): boolean {
  return !storedHash.startsWith(PBKDF2_PREFIX);
}

export function verifyOpenBotPinHashWithCrypto(
  pin: string,
  storedHash: string,
  cryptoAdapter: PinCryptoAdapter,
): { readonly valid: boolean; readonly needsMigration: boolean } {
  const pbkdf2Match = /^pbkdf2:v3:(\d+):([0-9a-f]{16,128}):([0-9a-f]{64})$/u.exec(storedHash);
  if (pbkdf2Match) {
    const iterations = Number.parseInt(pbkdf2Match[1]!, 10);
    const saltHex = pbkdf2Match[2]!;
    const expectedHex = pbkdf2Match[3]!;
    if (!Number.isInteger(iterations) || iterations <= 0) {
      return { valid: false, needsMigration: false };
    }
    const actualHex = derivePbkdf2Sha256Hex(pin, saltHex, iterations, cryptoAdapter);
    if (!actualHex) return { valid: false, needsMigration: false };
    const valid = constantTimeEqual(actualHex, expectedHex);
    return {
      valid,
      needsMigration: valid && iterations < DEFAULT_PBKDF2_ITERATIONS,
    };
  }
  if (storedHash.startsWith(SHA256_PREFIX)) {
    const body = storedHash.slice(SHA256_PREFIX.length);
    const sep = body.indexOf(":");
    if (sep <= 0) return { valid: false, needsMigration: false };
    const saltHex = body.slice(0, sep);
    const expectedHex = body.slice(sep + 1);
    const salt = hexToBytes(saltHex);
    if (!salt || expectedHex.length !== 64) return { valid: false, needsMigration: false };
    const actualHex = deriveSaltedSha256Hex(pin, salt, cryptoAdapter);
    const valid = constantTimeEqual(actualHex, expectedHex);
    return { valid, needsMigration: valid };
  }
  const valid = constantTimeEqual(hashLegacyFnv1aPin(pin), storedHash);
  return { valid, needsMigration: valid };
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

export function hasOpenBotUnlockMethod(config: OpenBotAppLockConfig): boolean {
  return config.pinHash !== null || config.biometricEnabled;
}

export function isOpenBotScopeProtected(
  config: OpenBotAppLockConfig,
  scope: OpenBotLockScope,
): boolean {
  if (!config.enabled || !hasOpenBotUnlockMethod(config)) return false;
  switch (scope) {
    case "app":
      return config.protectApp;
    case "vault":
      return config.protectVault || config.protectApp;
    case "remoteDesktop":
      return config.protectRemoteDesktop || config.protectApp;
    case "hub":
      return config.protectHub || config.protectApp;
  }
}

export function isOpenBotScopeLocked(
  state: OpenBotAppLockState,
  scope: OpenBotLockScope,
  _now = Date.now(),
): boolean {
  if (!isOpenBotScopeProtected(state.config, scope)) return false;
  return state.unlockedAt === null;
}

export function shouldLockAfterAway(
  state: OpenBotAppLockState,
  awayDurationMs: number | undefined,
  phoneLocked = false,
): boolean {
  if (!state.config.enabled || !hasOpenBotUnlockMethod(state.config)) return false;
  if (state.unlockedAt === null) return false;
  if (phoneLocked && state.config.lockWithPhone !== false) return true;
  if (awayDurationMs === undefined) return false;
  return awayDurationMs >= state.config.lockAfterMs;
}

/** Whether changing the PIN requires re-authenticating with the existing PIN or biometrics first. */
export function requiresOpenBotReauthForPinChange(current: OpenBotAppLockConfig): boolean {
  return current.pinHash !== null || (current.enabled && hasOpenBotUnlockMethod(current));
}

/**
 * Whether transitioning from `current` to `next` weakens App Lock protection and therefore MUST
 * require fresh current-PIN or biometric re-authentication before persisting.
 */
export function requiresOpenBotReauthForConfigChange(
  current: OpenBotAppLockConfig,
  next: OpenBotAppLockConfig,
): boolean {
  if (current.pinHash !== null && next.pinHash !== current.pinHash) {
    return true;
  }
  const armed = current.enabled && hasOpenBotUnlockMethod(current);
  if (!armed) return false;
  if (!next.enabled) return true;
  if (current.protectApp && !next.protectApp) return true;
  if (current.protectVault && !next.protectVault) return true;
  if (current.protectRemoteDesktop && !next.protectRemoteDesktop) return true;
  if (current.protectHub && !next.protectHub) return true;
  if (current.biometricEnabled && !next.biometricEnabled) return true;
  if (current.privacyCurtain && !next.privacyCurtain) return true;
  if (current.lockWithPhone !== false && next.lockWithPhone === false) return true;
  if (next.lockAfterMs > current.lockAfterMs) return true;
  return false;
}
