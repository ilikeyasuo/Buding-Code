import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  computeHostMemoryLevel,
  lowMemoryStopText,
  makeHostMemorySampler,
  makeMemoryHold,
  MEMORY_TURN_RESERVE_MS,
  type MemorySample,
  turnLimitForTotalMemory,
} from "./MemoryHold.ts";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

describe("MemoryHold", () => {
  it("computes hysteresis levels, turn reservations, and memory-sized turn limits", () => {
    expect(turnLimitForTotalMemory(4 * GIB)).toBe(2);
    expect(turnLimitForTotalMemory(8 * GIB)).toBe(8);
    expect(turnLimitForTotalMemory(16 * GIB)).toBe(16);

    const total = 4 * GIB;
    // lowBytes(4 GiB) = max(256+64=320 MiB, 491.52 MiB, min(512, 819.2)=512 MiB) = 512 MiB.
    expect(computeHostMemoryLevel({ total, available: 600 * MIB }, "ok", 0)).toBe("ok");
    expect(computeHostMemoryLevel({ total, available: 600 * MIB }, "ok", 1)).toBe("low");
    // Recovery margin is min(256 MiB, 0.1 * 4 GiB) = 256 MiB => stays low until >= 768 MiB.
    expect(computeHostMemoryLevel({ total, available: 700 * MIB }, "low", 0)).toBe("low");
    expect(computeHostMemoryLevel({ total, available: 800 * MIB }, "low", 0)).toBe("ok");
    // criticalBytes(4 GiB) = max(256 MiB, 0.06 * 4 GiB) = 256 MiB.
    expect(computeHostMemoryLevel({ total, available: 200 * MIB }, "ok", 0)).toBe("critical");
  });

  it.effect(
    "throttles drains under memory pressure, escalates releases on critical/held, and reschedules on recovery",
    () =>
      Effect.gen(function* () {
        let currentSample: MemorySample = { total: 4 * GIB, available: 2 * GIB };
        const events: string[] = [];
        const errors: Array<{ code: string; agentId?: string }> = [];

        const sampler = yield* makeHostMemorySampler({
          hostedPlan: true,
          readSample: () => Effect.succeed(currentSample),
        });
        const hold = yield* makeMemoryHold({
          memory: sampler,
          hooks: {
            scheduleAll: () => {
              events.push("scheduleAll");
            },
            retryWaiting: () => {
              events.push("retryWaiting");
            },
            releaseQuietBackgroundThreads: () =>
              Effect.sync(() => {
                events.push("releaseQuiet");
              }),
            releaseIdleThreads: () =>
              Effect.sync(() => {
                events.push("releaseIdle");
              }),
            releaseIdleBrowserTabs: () =>
              Effect.sync(() => {
                events.push("releaseTabs");
              }),
            emitError: (code, _error, agentId) => {
              errors.push({ code, ...(agentId !== undefined ? { agentId } : {}) });
            },
          },
        });

        yield* sampler.tick();
        expect(hold.mayDrain("bot-a")).toBe(true);
        expect(hold.turnLimit()).toBe(2);

        // Drop to "low" without held agents: only quiet background threads are released.
        currentSample = { total: 4 * GIB, available: 450 * MIB };
        yield* sampler.tick();
        yield* hold.sampleNow();
        expect(hold.mayDrain("bot-a")).toBe(false);
        expect(events).toContain("releaseQuiet");
        expect(events).not.toContain("releaseIdle");
        expect(lowMemoryStopText(sampler, "Claude")).toContain("larger plan");

        // Holding an agent emits host_memory_low once and escalates to idle threads + browser tabs.
        hold.held("bot-a");
        hold.held("bot-a");
        expect(errors).toEqual([{ code: "host_memory_low", agentId: "bot-a" }]);

        events.length = 0;
        yield* hold.sampleNow();
        expect(events).toEqual(["retryWaiting", "releaseQuiet", "releaseIdle", "releaseTabs"]);

        // Reserve expiration after 60s and recovery to "ok" clears held agents and reschedules all.
        const release = hold.reserveTurn();
        yield* TestClock.adjust(Duration.millis(MEMORY_TURN_RESERVE_MS));
        release();
        currentSample = { total: 4 * GIB, available: 2 * GIB };
        yield* sampler.tick();
        events.length = 0;
        yield* hold.sampleNow();
        expect(hold.mayDrain("bot-a")).toBe(true);
        expect(events).toEqual(["retryWaiting", "scheduleAll"]);
      }).pipe(Effect.scoped),
  );
});
