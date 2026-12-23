import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hasOpenBotUnlockMethod,
  hashOpenBotPin,
  hashOpenBotPinWithSalt,
  isOpenBotScopeLocked,
  isOpenBotScopeProtected,
  legacyFnv1aPinHash,
  openbotPinBlockedUntil,
  requiresOpenBotReauthForConfigChange,
  requiresOpenBotReauthForPinChange,
  sha256Hex,
  shouldLockAfterAway,
  verifyOpenBotPinHashSync,
} from "./openbotAppLockLogic";

describe("openbotAppLockLogic", () => {
  it("computes standard SHA-256 vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashes PINs with unique random salts and verifies cleanly", () => {
    const first = hashOpenBotPin("1234");
    const second = hashOpenBotPin("1234");
    expect(first).toMatch(/^sha256:v2:\d+:[0-9a-f]{32}:[0-9a-f]{64}$/u);
    expect(first).not.toContain("1234");
    expect(first).not.toBe(second);

    expect(verifyOpenBotPinHashSync("1234", first)).toEqual({
      matched: true,
      needsMigration: false,
    });
    expect(verifyOpenBotPinHashSync("4321", first)).toEqual({
      matched: false,
      needsMigration: false,
    });

    const deterministic = hashOpenBotPinWithSalt("2468", "00112233445566778899aabbccddeeff", 10);
    expect(verifyOpenBotPinHashSync("2468", deterministic)).toEqual({
      matched: true,
      needsMigration: false,
    });
  });

  it("verifies legacy FNV-1a hashes and flags them for transparent migration", () => {
    const legacy = legacyFnv1aPinHash("5678");
    expect(verifyOpenBotPinHashSync("5678", legacy)).toEqual({
      matched: true,
      needsMigration: true,
    });
    expect(verifyOpenBotPinHashSync("0000", legacy)).toEqual({
      matched: false,
      needsMigration: false,
    });
  });

  it("enforces exponential lockout after 4 failed attempts", () => {
    const now = 1_000_000;
    expect(openbotPinBlockedUntil({ failures: 4, lastFailureAt: now }, now)).toBeNull();
    expect(openbotPinBlockedUntil({ failures: 5, lastFailureAt: now }, now)).toBe(now + 30_000);
    expect(openbotPinBlockedUntil({ failures: 6, lastFailureAt: now }, now)).toBe(now + 60_000);
    expect(openbotPinBlockedUntil({ failures: 5, lastFailureAt: now }, now + 31_000)).toBeNull();
  });

  it("locks enabled scopes without foreground timeout and respects away/phone-lock & biometric-only mode", () => {
    const config = {
      ...DEFAULT_OPENBOT_LOCK_CONFIG,
      enabled: true,
      pinHash: hashOpenBotPin("2468"),
      protectApp: false,
      protectVault: true,
      protectRemoteDesktop: true,
      protectHub: false,
      lockAfterMs: 60_000,
    };
    expect(
      isOpenBotScopeLocked(
        { config, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: null },
        "vault",
        10_000,
      ),
    ).toBe(true);
    expect(
      isOpenBotScopeLocked(
        { config, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: null },
        "hub",
        10_000,
      ),
    ).toBe(false);
    expect(
      isOpenBotScopeLocked(
        { config, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: null },
        "app",
        10_000,
      ),
    ).toBe(false);
    expect(
      isOpenBotScopeLocked(
        {
          config: { ...config, protectApp: true },
          attempts: { failures: 0, lastFailureAt: 0 },
          unlockedAt: null,
        },
        "app",
        10_000,
      ),
    ).toBe(true);
    expect(
      isOpenBotScopeLocked(
        {
          config: { ...config, protectApp: true },
          attempts: { failures: 0, lastFailureAt: 0 },
          unlockedAt: null,
        },
        "hub",
        10_000,
      ),
    ).toBe(true);
    // Active foreground sessions stay unlocked even after lockAfterMs elapses.
    const unlocked = { config, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: 10_000 };
    expect(isOpenBotScopeLocked(unlocked, "vault", 40_000)).toBe(false);
    expect(isOpenBotScopeLocked(unlocked, "vault", 750_000)).toBe(false);

    // Background awayMs and phone lock trigger locking.
    expect(shouldLockAfterAway(unlocked, 30_000, false)).toBe(false);
    expect(shouldLockAfterAway(unlocked, 60_000, false)).toBe(true);
    expect(shouldLockAfterAway(unlocked, 0, true)).toBe(true);
    expect(
      shouldLockAfterAway(
        { ...unlocked, config: { ...config, lockWithPhone: false } },
        1_000,
        true,
      ),
    ).toBe(false);
    expect(
      shouldLockAfterAway({ ...unlocked, config: { ...config, lockAfterMs: 0 } }, 0, false),
    ).toBe(true);

    // Biometric-only config (no pinHash) protects enabled scopes.
    const bioOnly = {
      ...DEFAULT_OPENBOT_LOCK_CONFIG,
      enabled: true,
      pinHash: null,
      biometricEnabled: true,
      protectVault: true,
    };
    expect(hasOpenBotUnlockMethod(bioOnly)).toBe(true);
    expect(isOpenBotScopeProtected(bioOnly, "vault")).toBe(true);
    expect(
      isOpenBotScopeLocked(
        { config: bioOnly, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: null },
        "vault",
      ),
    ).toBe(true);
  });

  it("requires re-authentication before disabling lock, changing PIN, or weakening protected scopes", () => {
    const pinHash = hashOpenBotPin("2468");
    const armedDefault = {
      ...DEFAULT_OPENBOT_LOCK_CONFIG,
      enabled: true,
      pinHash,
      biometricEnabled: true,
      protectApp: false,
      protectVault: true,
      protectRemoteDesktop: true,
      protectHub: false,
      lockAfterMs: 60_000,
    };

    // Disabling App Lock or turning off protected scopes MUST require re-auth.
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, enabled: false }),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, protectVault: false }),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, {
        ...armedDefault,
        protectRemoteDesktop: false,
      }),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(
        { ...armedDefault, protectApp: true },
        { ...armedDefault, protectApp: false },
      ),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(
        { ...armedDefault, protectHub: true },
        { ...armedDefault, protectHub: false },
      ),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, {
        ...armedDefault,
        biometricEnabled: false,
      }),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, {
        ...armedDefault,
        privacyCurtain: false,
      }),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, lockWithPhone: false }),
    ).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, lockAfterMs: 300_000 }),
    ).toBe(true);

    // Changing an existing PIN always requires re-auth, even if lock is toggled off.
    expect(requiresOpenBotReauthForPinChange(armedDefault)).toBe(true);
    expect(requiresOpenBotReauthForPinChange({ ...armedDefault, enabled: false })).toBe(true);
    expect(
      requiresOpenBotReauthForConfigChange(
        { ...armedDefault, enabled: false },
        { ...armedDefault, enabled: false, pinHash: hashOpenBotPin("9999") },
      ),
    ).toBe(true);

    // Initial setup or strictly strengthening changes do NOT require re-auth.
    expect(requiresOpenBotReauthForPinChange(DEFAULT_OPENBOT_LOCK_CONFIG)).toBe(false);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, protectApp: true }),
    ).toBe(false);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, protectHub: true }),
    ).toBe(false);
    expect(
      requiresOpenBotReauthForConfigChange(armedDefault, { ...armedDefault, lockAfterMs: 0 }),
    ).toBe(false);
  });
});
