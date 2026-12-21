import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hashOpenBotPin,
  hashOpenBotPinWithSalt,
  isOpenBotScopeLocked,
  legacyFnv1aPinHash,
  openbotPinBlockedUntil,
  sha256Hex,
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

  it("locks enabled scopes including full-app lock and respects timeout window", () => {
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
    expect(
      isOpenBotScopeLocked(
        { config, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: 10_000 },
        "vault",
        40_000,
      ),
    ).toBe(false);
    expect(
      isOpenBotScopeLocked(
        { config, attempts: { failures: 0, lastFailureAt: 0 }, unlockedAt: 10_000 },
        "vault",
        75_000,
      ),
    ).toBe(true);
  });
});
