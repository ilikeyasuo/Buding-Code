export type OpenBotLockScope = "app" | "vault" | "remoteDesktop" | "hub";

export interface OpenBotAppLockConfig {
  readonly enabled: boolean;
  readonly pinHash: string | null;
  readonly pinLength?: number | null;
  readonly biometricEnabled: boolean;
  readonly protectApp: boolean;
  readonly privacyCurtain: boolean;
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

const FREE_FAILURES = 4;
const FAILURE_DELAYS_MS = [30_000, 60_000, 300_000, 900_000, 3_600_000] as const;
export const DEFAULT_SHA256_ITERATIONS = 1_000;
export const DEFAULT_PBKDF2_ITERATIONS = 30_000;

export const DEFAULT_OPENBOT_LOCK_CONFIG: OpenBotAppLockConfig = {
  enabled: false,
  pinHash: null,
  pinLength: null,
  biometricEnabled: false,
  protectApp: false,
  privacyCurtain: true,
  protectVault: true,
  protectRemoteDesktop: true,
  protectHub: false,
  lockAfterMs: 5 * 60_000,
  lockWithPhone: true,
};

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(++i);
      const cp = 0x10000 + (((code - 0xd800) << 10) | (low - 0xdc00));
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return Uint8Array.from(bytes);
}

/** Pure-TS FIPS 180-4 SHA-256 returning lowercase 64-char hex. */
export function sha256Hex(input: string): string {
  const msg = utf8Bytes(input);
  const bitLen = msg.length * 8;
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_0000_0000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

export function timingSafeEqualString(left: string, right: string): boolean {
  let diff = left.length ^ right.length;
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** Legacy FNV-1a 64-bit hash retained solely to verify and migrate pre-v2 stored PIN hashes. */
export function legacyFnv1aPinHash(pin: string): string {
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

export function isLegacyFnv1aPinHash(storedHash: string): boolean {
  return /^[0-9a-f]{16}$/u.test(storedHash);
}

/** Stretched salted SHA-256 PIN digest formatted as `sha256:v2:<iterations>:<saltHex>:<digestHex>`. */
export function hashOpenBotPinWithSalt(
  pin: string,
  saltHex: string,
  iterations = DEFAULT_SHA256_ITERATIONS,
): string {
  const cleanPin = pin.trim();
  const safeIterations = Math.max(1, Math.floor(iterations));
  let digest = sha256Hex(`t3code:openbot-lock:v2:${saltHex}:${cleanPin}`);
  for (let i = 1; i < safeIterations; i += 1) {
    digest = sha256Hex(`${saltHex}:${digest}:${cleanPin}`);
  }
  return `sha256:v2:${safeIterations}:${saltHex}:${digest}`;
}

export function formatPbkdf2PinHash(
  saltHex: string,
  digestHex: string,
  iterations: number,
): string {
  return `pbkdf2:v3:${iterations}:${saltHex}:${digestHex}`;
}

export interface ParsedPbkdf2PinHash {
  readonly iterations: number;
  readonly saltHex: string;
  readonly digestHex: string;
}

export function parsePbkdf2PinHash(storedHash: string): ParsedPbkdf2PinHash | null {
  const match = /^pbkdf2:v3:(\d+):([0-9a-f]{16,128}):([0-9a-f]{64})$/u.exec(storedHash);
  if (!match) return null;
  const iterations = Number.parseInt(match[1]!, 10);
  if (!Number.isInteger(iterations) || iterations <= 0) return null;
  return { iterations, saltHex: match[2]!, digestHex: match[3]! };
}

/** Synchronous salted SHA-256 PIN digest (pass random saltHex in production). */
export function hashOpenBotPin(pin: string, saltHex?: string): string {
  const effectiveSalt = saltHex ?? generateFallbackSaltHex();
  return hashOpenBotPinWithSalt(pin, effectiveSalt, DEFAULT_SHA256_ITERATIONS);
}

function generateFallbackSaltHex(): string {
  const bytes = new Uint8Array(16);
  const webCrypto = (
    globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }
  ).crypto;
  if (webCrypto?.getRandomValues) {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface PinVerificationResult {
  readonly matched: boolean;
  readonly needsMigration: boolean;
}

/** Verifies salted SHA-256 (`sha256:v2:...`) or legacy FNV-1a (`[0-9a-f]{16}`) PIN hashes synchronously. */
export function verifyOpenBotPinHashSync(pin: string, storedHash: string): PinVerificationResult {
  const shaMatch = /^sha256:v2:(\d+):([0-9a-f]{16,128}):([0-9a-f]{64})$/u.exec(storedHash);
  if (shaMatch) {
    const iterations = Number.parseInt(shaMatch[1]!, 10);
    const saltHex = shaMatch[2]!;
    const expected = hashOpenBotPinWithSalt(pin, saltHex, iterations);
    return {
      matched: timingSafeEqualString(expected, storedHash),
      needsMigration: false,
    };
  }
  if (isLegacyFnv1aPinHash(storedHash)) {
    const legacy = legacyFnv1aPinHash(pin);
    const matched = timingSafeEqualString(legacy, storedHash);
    return { matched, needsMigration: matched };
  }
  return { matched: false, needsMigration: false };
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
      return config.protectApp || config.protectVault;
    case "remoteDesktop":
      return config.protectApp || config.protectRemoteDesktop;
    case "hub":
      return config.protectApp || config.protectHub;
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
  awayMs: number | null | undefined,
  phoneLocked = false,
): boolean {
  if (!state.config.enabled || !hasOpenBotUnlockMethod(state.config)) return false;
  if (state.unlockedAt === null) return false;
  if (phoneLocked && state.config.lockWithPhone !== false) return true;
  if (awayMs === null || awayMs === undefined) return false;
  return awayMs >= state.config.lockAfterMs;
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
