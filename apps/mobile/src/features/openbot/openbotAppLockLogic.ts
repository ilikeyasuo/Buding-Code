export type OpenBotLockScope = "vault" | "remoteDesktop" | "hub";

export interface OpenBotAppLockConfig {
  readonly enabled: boolean;
  readonly pinHash: string | null;
  readonly pinLength?: number | null;
  readonly biometricEnabled: boolean;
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

const FREE_FAILURES = 4;
const FAILURE_DELAYS_MS = [30_000, 60_000, 300_000, 900_000, 3_600_000] as const;

export const DEFAULT_OPENBOT_LOCK_CONFIG: OpenBotAppLockConfig = {
  enabled: false,
  pinHash: null,
  pinLength: null,
  biometricEnabled: true,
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
