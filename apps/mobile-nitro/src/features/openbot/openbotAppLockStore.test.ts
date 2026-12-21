// oxlint-disable effecttsgo/node-builtin-import -- node:crypto stands in for native CryptoKit/MessageDigest.
/// <reference types="node" />

import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hashLegacyFnv1aPin,
  hashOpenBotPinWithCrypto,
  isLegacyOpenBotPinHash,
  isOpenBotScopeLocked,
  isOpenBotScopeProtected,
  openbotPinBlockedUntil,
  shouldLockAfterAway,
  verifyOpenBotPinHashWithCrypto,
  type PinCryptoAdapter,
} from "./openbotAppLock.logic.ts";

const nodeCrypto: PinCryptoAdapter = {
  randomBytes: (length) => new Uint8Array(NodeCrypto.randomBytes(length)),
  sha256: (bytes) => new Uint8Array(NodeCrypto.createHash("sha256").update(bytes).digest()),
};

describe("openbotAppLock.logic", () => {
  it("hashes PINs with salted SHA-256 and verifies them cleanly", () => {
    const hash1 = hashOpenBotPinWithCrypto("1234", nodeCrypto);
    const hash2 = hashOpenBotPinWithCrypto("1234", nodeCrypto);
    expect(hash1.startsWith("sha256:v2:")).toBe(true);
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
  });

  it("verifies legacy FNV-1a hashes and flags them for migration", () => {
    const legacy = hashLegacyFnv1aPin("2468");
    expect(isLegacyOpenBotPinHash(legacy)).toBe(true);
    expect(verifyOpenBotPinHashWithCrypto("2468", legacy, nodeCrypto)).toEqual({
      valid: true,
      needsMigration: true,
    });
    expect(verifyOpenBotPinHashWithCrypto("1111", legacy, nodeCrypto)).toEqual({
      valid: false,
      needsMigration: false,
    });
  });

  it("protects full app and scoped surfaces with either PIN or biometrics and enforces away timeout", () => {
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
    expect(isOpenBotScopeLocked(unlocked, "app", 2000)).toBe(false);
    expect(shouldLockAfterAway(unlocked, 30_000)).toBe(false);
    expect(shouldLockAfterAway(unlocked, 60_000)).toBe(true);
    expect(openbotPinBlockedUntil({ failures: 5, lastFailureAt: 1000 }, 2000)).toBe(31_000);
  });
});
