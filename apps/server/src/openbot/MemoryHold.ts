import type { HostResourcesSnapshot } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import type * as HostResources from "../resourceTelemetry/HostResources.ts";

export type HostMemoryLevel = "ok" | "low" | "critical";

export interface MemorySample {
  readonly total: number;
  readonly available: number;
}

export interface HostMemory {
  level(): HostMemoryLevel;
  recentShortage(): boolean;
  turnLimit(): number;
  reserveTurn(): () => void;
  subscribe(listener: () => void): () => void;
  readonly hostedPlan: boolean;
}

export interface MemoryHoldHooks {
  readonly scheduleAll: () => void;
  readonly retryWaiting: () => void;
  readonly releaseIdleThreads: () => Effect.Effect<void, Error>;
  readonly releaseQuietBackgroundThreads: () => Effect.Effect<void, Error>;
  readonly releaseIdleBrowserTabs: () => Effect.Effect<void, Error>;
  readonly emitError: (code: string, error: unknown, agentId?: string) => void;
}

export interface MemoryHoldOptions {
  readonly memory: HostMemory | null;
  readonly chosenTurnLimit?: () => number | "unlimited" | null;
  readonly hooks: MemoryHoldHooks;
}

export interface HostMemorySamplerOptions {
  readonly readSample: () => Effect.Effect<MemorySample | null>;
  readonly hostedPlan?: boolean;
  readonly sampleInterval?: Duration.Duration;
  readonly onError?: (message: string, error: unknown) => void;
}

export const MEMORY_HOLD_SLOT_RETRY_INTERVAL = Duration.seconds(5);
export const MEMORY_SAMPLE_INTERVAL = Duration.seconds(5);

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
export const MEMORY_TURN_RESERVE_BYTES = 300 * MIB;
export const MEMORY_TURN_RESERVE_MS = 60_000;
export const MEMORY_RECOVER_MARGIN_BYTES = 256 * MIB;
export const MEMORY_SHORTAGE_WINDOW_MS = 60_000;
export const SMALL_HOSTED_SERVER_BYTES = 7 * GIB;
export const SMALL_HOSTED_SERVER_BROWSER_TABS = 5;

const LOW_MEMORY_HOSTED_MESSAGE =
  "This server is low on memory. Your message waits in the queue and starts when memory is free. A larger plan gives the server more memory.";
const LOW_MEMORY_SERVER_MESSAGE =
  "This server is low on memory. Your message waits in the queue and starts when memory is free.";

export function criticalMemoryBytes(sample: MemorySample): number {
  return Math.max(256 * MIB, sample.total * 0.06);
}

export function lowMemoryBytes(sample: MemorySample): number {
  return Math.max(
    criticalMemoryBytes(sample) + 64 * MIB,
    sample.total * 0.12,
    Math.min(512 * MIB, sample.total * 0.2),
  );
}

export function isMemoryLow(sample: MemorySample): boolean {
  return sample.available < lowMemoryBytes(sample);
}

export function computeHostMemoryLevel(
  sample: MemorySample | null,
  currentLevel: HostMemoryLevel,
  activeReservations: number,
): HostMemoryLevel {
  if (!sample) return "ok";
  if (sample.available < criticalMemoryBytes(sample)) return "critical";
  const free = sample.available - activeReservations * MEMORY_TURN_RESERVE_BYTES;
  const low = lowMemoryBytes(sample);
  if (free < low) return "low";
  if (
    currentLevel !== "ok" &&
    free < low + Math.min(MEMORY_RECOVER_MARGIN_BYTES, sample.total * 0.1)
  ) {
    return "low";
  }
  return "ok";
}

export function turnLimitForTotalMemory(totalBytes: number): 2 | 8 | 16 {
  if (totalBytes <= 5 * GIB) return 2;
  if (totalBytes <= 10 * GIB) return 8;
  return 16;
}

export function memorySampleFromHostResources(snapshot: HostResourcesSnapshot): MemorySample {
  return {
    total: snapshot.totalMemoryBytes,
    available: snapshot.availableMemoryBytes,
  };
}

export function lowMemoryStopText(memory: HostMemory | null, provider: string): string | null {
  if (!memory?.recentShortage()) return null;
  return memory.hostedPlan
    ? `${provider} stopped while this server was low on memory. Let fewer agents work at the same time, then send the message again. A larger plan gives the server more memory.`
    : `${provider} stopped while this server was low on memory. Let fewer agents work at the same time, then send the message again.`;
}

export interface HostMemorySampler extends HostMemory {
  readonly sample: () => MemorySample | null;
  readonly tick: () => Effect.Effect<void>;
  readonly start: () => Effect.Effect<void>;
  readonly stop: () => Effect.Effect<void>;
  readonly browserTabLimit: (defaultLimit: number) => number;
}

export const makeHostMemorySampler = Effect.fn("MemoryHold.makeHostMemorySampler")(function* (
  options: HostMemorySamplerOptions,
): Effect.fn.Return<HostMemorySampler, never, Scope.Scope> {
  const clock = yield* Clock.Clock;
  const scope = yield* Effect.scope;
  const hostedPlan = options.hostedPlan ?? false;
  const interval = options.sampleInterval ?? MEMORY_SAMPLE_INTERVAL;
  const listeners = new Set<() => void>();
  const reservations = new Set<{ at: number }>();
  let currentSample: MemorySample | null = null;
  let currentLevel: HostMemoryLevel = "ok";
  let shortAt: number | null = null;
  let pollFiber: Fiber.Fiber<void, never> | null = null;
  let ticking = false;

  const nowMs = () => clock.currentTimeMillisUnsafe();

  const recomputeLevel = (): HostMemoryLevel => {
    const now = nowMs();
    for (const reservation of reservations) {
      if (now - reservation.at >= MEMORY_TURN_RESERVE_MS) {
        reservations.delete(reservation);
      }
    }
    return computeHostMemoryLevel(currentSample, currentLevel, reservations.size);
  };

  const notifyListeners = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        options.onError?.("A server memory listener failed.", error);
      }
    }
  };

  const tick = Effect.fn("MemoryHold.HostMemorySampler.tick")(function* () {
    if (ticking) return;
    ticking = true;
    yield* Effect.gen(function* () {
      const next = yield* options.readSample().pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            options.onError?.("The server could not read its memory use.", cause);
            return null;
          }),
        ),
      );
      currentSample = next;
      if (next && isMemoryLow(next)) {
        shortAt = nowMs();
      }
      currentLevel = recomputeLevel();
      notifyListeners();
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          ticking = false;
        }),
      ),
    );
  });

  const stop = Effect.fn("MemoryHold.HostMemorySampler.stop")(function* () {
    const fiber = pollFiber;
    pollFiber = null;
    if (fiber) {
      yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
    }
  });

  const start = Effect.fn("MemoryHold.HostMemorySampler.start")(function* () {
    if (pollFiber) return;
    yield* tick();
    pollFiber = yield* Effect.forkIn(
      tick().pipe(Effect.repeat(Schedule.spaced(interval)), Effect.asVoid),
      scope,
    );
  });

  yield* Effect.addFinalizer(() => stop());

  return {
    hostedPlan,
    level: () => currentLevel,
    sample: () => currentSample,
    recentShortage: () => shortAt !== null && nowMs() - shortAt <= MEMORY_SHORTAGE_WINDOW_MS,
    turnLimit: () => turnLimitForTotalMemory(currentSample?.total ?? 0),
    browserTabLimit: (defaultLimit) =>
      hostedPlan && currentSample !== null && currentSample.total < SMALL_HOSTED_SERVER_BYTES
        ? SMALL_HOSTED_SERVER_BROWSER_TABS
        : defaultLimit,
    reserveTurn: () => {
      const reservation = { at: nowMs() };
      reservations.add(reservation);
      currentLevel = recomputeLevel();
      return () => {
        if (reservations.delete(reservation)) {
          currentLevel = recomputeLevel();
        }
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tick,
    start,
    stop,
  };
});

export const makeHostMemoryFromHostResources = Effect.fn("MemoryHold.fromHostResources")(function* (
  hostResources: HostResources.HostResources["Service"],
  options?: Omit<HostMemorySamplerOptions, "readSample">,
): Effect.fn.Return<HostMemorySampler, never, Scope.Scope> {
  return yield* makeHostMemorySampler({
    ...options,
    readSample: () => hostResources.read.pipe(Effect.map(memorySampleFromHostResources)),
  });
});

export interface MemoryHold {
  readonly start: () => Effect.Effect<void>;
  readonly dispose: () => Effect.Effect<void>;
  readonly mayDrain: (agentId: string) => boolean;
  readonly held: (agentId: string) => void;
  readonly reserveTurn: () => () => void;
  readonly turnLimit: () => number | null;
  readonly sampleNow: () => Effect.Effect<void>;
}

export const makeMemoryHold = Effect.fn("MemoryHold.make")(function* (
  options: MemoryHoldOptions,
): Effect.fn.Return<MemoryHold, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  const memory = options.memory;
  const chosenTurnLimit = options.chosenTurnLimit ?? (() => null);
  const hooks = options.hooks;

  const told = new Set<string>();
  let releaseFailed = false;
  let releasing = false;
  let criticalReleased = false;
  let unsubscribe: (() => void) | null = null;
  let workerFiber: Fiber.Fiber<void, never> | null = null;
  let sampleQueue: Queue.Queue<void> | null = null;

  const runSampled = Effect.fn("MemoryHold.sampled")(function* () {
    hooks.retryWaiting();
    const level = memory?.level() ?? "ok";
    if (level !== "critical") criticalReleased = false;
    const critical = level === "critical" && !criticalReleased;
    if (!releasing && level !== "ok") {
      releasing = true;
      const releases: Array<Effect.Effect<void, Error>> = [hooks.releaseQuietBackgroundThreads()];
      if (critical || told.size > 0) {
        releases.push(hooks.releaseIdleThreads(), hooks.releaseIdleBrowserTabs());
      }
      if (critical) criticalReleased = true;
      yield* Effect.forEach(
        releases,
        (release) =>
          release.pipe(
            Effect.catch((failure) =>
              Effect.sync(() => {
                if (releaseFailed && !critical) return;
                releaseFailed = true;
                hooks.emitError("idle_thread_release_failed", failure);
              }),
            ),
          ),
        { discard: true },
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            releasing = false;
          }),
        ),
      );
    }
    if (level === "ok") releaseFailed = false;
    if (level === "ok" && told.size > 0) {
      told.clear();
      hooks.scheduleAll();
    }
  });

  const dispose = Effect.fn("MemoryHold.dispose")(function* () {
    unsubscribe?.();
    unsubscribe = null;
    const queue = sampleQueue;
    sampleQueue = null;
    if (queue) {
      yield* Queue.shutdown(queue).pipe(Effect.ignore);
    }
    const fiber = workerFiber;
    workerFiber = null;
    if (fiber) {
      yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
    }
  });

  const start = Effect.fn("MemoryHold.start")(function* () {
    if (unsubscribe) return;
    if (!memory) {
      workerFiber = yield* Effect.forkIn(
        Effect.sync(() => {
          if (typeof chosenTurnLimit() === "number") {
            hooks.retryWaiting();
          }
        }).pipe(Effect.repeat(Schedule.spaced(MEMORY_HOLD_SLOT_RETRY_INTERVAL)), Effect.asVoid),
        scope,
      );
      unsubscribe = () => {};
      return;
    }
    // Coalesce bursty memory ticks onto a single bounded queue processed inside the owning scope.
    const queue = yield* Queue.dropping<void>(1);
    sampleQueue = queue;
    workerFiber = yield* Effect.forkIn(
      Queue.take(queue).pipe(Effect.andThen(runSampled()), Effect.forever, Effect.ignore),
      scope,
    );
    unsubscribe = memory.subscribe(() => {
      Queue.offerUnsafe(queue, undefined);
    });
  });

  yield* Effect.addFinalizer(() => dispose());

  const mayDrain = (_agentId: string): boolean => (memory?.level() ?? "ok") === "ok";

  const held = (agentId: string): void => {
    if (told.has(agentId)) return;
    told.add(agentId);
    const message = memory?.hostedPlan ? LOW_MEMORY_HOSTED_MESSAGE : LOW_MEMORY_SERVER_MESSAGE;
    hooks.emitError("host_memory_low", new Error(message), agentId);
  };

  const reserveTurn = (): (() => void) => memory?.reserveTurn() ?? (() => {});

  const turnLimit = (): number | null => {
    const chosen = chosenTurnLimit();
    if (chosen === "unlimited") return null;
    return chosen ?? memory?.turnLimit() ?? null;
  };

  return {
    start,
    dispose,
    mayDrain,
    held,
    reserveTurn,
    turnLimit,
    sampleNow: runSampled,
  };
});
