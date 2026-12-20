import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_OPENBOT_LOCK_CONFIG,
  hashOpenBotPin,
  isOpenBotScopeLocked,
  openbotPinBlockedUntil,
} from "./openbotAppLockLogic";

describe("openbotAppLockLogic", () => {
  it("hashes PINs deterministically without storing plaintext", () => {
    const hashed = hashOpenBotPin("1234");
    expect(hashed).toBe(hashOpenBotPin("1234"));
    expect(hashed).not.toContain("1234");
    expect(hashed).not.toBe(hashOpenBotPin("4321"));
  });

  it("enforces exponential lockout after 4 failed attempts", () => {
    const now = 1_000_000;
    expect(openbotPinBlockedUntil({ failures: 4, lastFailureAt: now }, now)).toBeNull();
    expect(openbotPinBlockedUntil({ failures: 5, lastFailureAt: now }, now)).toBe(now + 30_000);
    expect(openbotPinBlockedUntil({ failures: 6, lastFailureAt: now }, now)).toBe(now + 60_000);
    expect(openbotPinBlockedUntil({ failures: 5, lastFailureAt: now }, now + 31_000)).toBeNull();
  });

  it("locks only enabled scopes and respects timeout window", () => {
    const config = {
      ...DEFAULT_OPENBOT_LOCK_CONFIG,
      enabled: true,
      pinHash: hashOpenBotPin("2468"),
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
