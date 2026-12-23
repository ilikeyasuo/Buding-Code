// oxlint-disable effecttsgo/node-builtin-import -- node:crypto stands in for native CryptoKit/MessageDigest.
/// <reference types="node" />

import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  DEFAULT_PBKDF2_ITERATIONS,
  hashLegacyFnv1aPin,
  hashLegacySha256PinWithCrypto,
  hashOpenBotPinWithCrypto,
  isLegacyOpenBotPinHash,
  isOpenBotScopeLocked,
  isOpenBotScopeProtected,
  openbotPinBlockedUntil,
  requiresOpenBotReauthForConfigChange,
  requiresOpenBotReauthForPinChange,
  shouldLockAfterAway,
  verifyOpenBotPinHashWithCrypto,
  type PinCryptoAdapter,
} from "./openbotAppLock.logic.ts";

const nodeCrypto: PinCryptoAdapter = {
  randomBytes: (length) => new Uint8Array(NodeCrypto.randomBytes(length)),
  sha256: (bytes) => new Uint8Array(NodeCrypto.createHash("sha256").update(bytes).digest()),
  pbkdf2Sha256: (password, saltHex, iterations) =>
    new Uint8Array(
      NodeCrypto.pbkdf2Sync(password, Buffer.from(saltHex, "hex"), iterations, 32, "sha256"),
    ),
};

describe("openbotAppLock.logic", () => {
  it("hashes PINs with 30,000-round PBKDF2-HMAC-SHA256 and verifies cleanly", () => {
    const hash1 = hashOpenBotPinWithCrypto("1234", nodeCrypto);
    const hash2 = hashOpenBotPinWithCrypto("1234", nodeCrypto);
    expect(hash1.startsWith(`pbkdf2:v3:${DEFAULT_PBKDF2_ITERATIONS}:`)).toBe(true);
    expect(hash1).not.toBe(hash2);
    expect(isLegacyOpenBotPinHash(hash1)).toBe(false);

    expect(verifyOpenBotPinHashWithCrypto("1234", hash1, nodeCrypto)).toEqual({
      valid: true,
      needsMigration: false,
    });
    expect(verifyOpenBotPinHashWithCrypto("9999", hash1, nodeCrypto)).toEqual({
      valid: false,
      needsMigration: false,
    });

    // Pure-TS PBKDF2-HMAC-SHA256 fallback matches native Node PBKDF2 output.
    const fallbackCrypto: PinCryptoAdapter = {
      randomBytes: nodeCrypto.randomBytes,
      sha256: nodeCrypto.sha256,
    };
    const smallHash = hashOpenBotPinWithCrypto("4321", nodeCrypto, 10);
    expect(verifyOpenBotPinHashWithCrypto("4321", smallHash, fallbackCrypto)).toEqual({
      valid: true,
      needsMigration: true,
    });
  });

  it("verifies legacy SHA-256 v2 and FNV-1a hashes and flags both for transparent migration", () => {
    const legacyV2 = hashLegacySha256PinWithCrypto("2468", nodeCrypto);
    expect(isLegacyOpenBotPinHash(legacyV2)).toBe(true);
    expect(verifyOpenBotPinHashWithCrypto("2468", legacyV2, nodeCrypto)).toEqual({
      valid: true,
      needsMigration: true,
    });

    const legacyV1 = hashLegacyFnv1aPin("2468");
    expect(isLegacyOpenBotPinHash(legacyV1)).toBe(true);
    expect(verifyOpenBotPinHashWithCrypto("2468", legacyV1, nodeCrypto)).toEqual({
      valid: true,
      needsMigration: true,
    });
    expect(verifyOpenBotPinHashWithCrypto("1111", legacyV1, nodeCrypto)).toEqual({
      valid: false,
      needsMigration: false,
    });
  });

  it("protects scopes without foreground timeout and enforces immediate/away/phone-lock rules", () => {
    const bioOnly = {
      ...DEFAULT_OPENBOT_LOCK_CONFIG,
      enabled: true,
      pinHash: null,
      biometricEnabled: true,
      protectApp: true,
      lockAfterMs: 60_000,
    };
    expect(isOpenBotScopeProtected(bioOnly, "app")).toBe(true);
    expect(isOpenBotScopeProtected(bioOnly, "vault")).toBe(true);
    expect(
      isOpenBotScopeLocked(
        { config: bioOnly, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: null },
        "app",
      ),
    ).toBe(true);
    const unlocked = {
      config: bioOnly,
      attempts: { failures: 0, lastFailureAt: 0 },
      unlockedAt: 1000,
    };
    // Does not lock while actively using the app in foreground.
    expect(isOpenBotScopeLocked(unlocked, "app", 2000)).toBe(false);
    expect(isOpenBotScopeLocked(unlocked, "app", 900_000)).toBe(false);

    // Locks on background away duration or phone lock.
    expect(shouldLockAfterAway(unlocked, 30_000, false)).toBe(false);
    expect(shouldLockAfterAway(unlocked, 60_000, false)).toBe(true);
    expect(shouldLockAfterAway(unlocked, 0, true)).toBe(true);
    expect(
      shouldLockAfterAway(
        { ...unlocked, config: { ...bioOnly, lockWithPhone: false } },
        1_000,
        true,
      ),
    ).toBe(false);

    // lockAfterMs === 0 locks immediately upon returning from background.
    const immediate = { ...unlocked, config: { ...bioOnly, lockAfterMs: 0 } };
    expect(shouldLockAfterAway(immediate, 0, false)).toBe(true);
    expect(shouldLockAfterAway(immediate, 50, false)).toBe(true);
    expect(shouldLockAfterAway(immediate, undefined, false)).toBe(false);

    expect(openbotPinBlockedUntil({ failures: 5, lastFailureAt: 1000 }, 2000)).toBe(31_000);
  });

  it("requires re-authentication before disabling lock, changing PIN, or weakening protected scopes", () => {
    const pinHash = hashOpenBotPinWithCrypto("2468", nodeCrypto, 10);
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

    expect(requiresOpenBotReauthForPinChange(armedDefault)).toBe(true);
    expect(requiresOpenBotReauthForPinChange({ ...armedDefault, enabled: false })).toBe(true);
    expect(requiresOpenBotReauthForPinChange(DEFAULT_OPENBOT_LOCK_CONFIG)).toBe(false);

    // Strengthening changes do not require re-auth.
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
