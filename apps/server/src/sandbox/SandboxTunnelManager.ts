import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// Match ManagedEndpointRuntime: cloudflared on a half-open HTTP/2 socket can ignore SIGTERM.
const QUICK_TUNNEL_FORCE_KILL_AFTER = Duration.seconds(5);
const QUICK_TUNNEL_STARTUP_TIMEOUT = Duration.seconds(30);
const TRYCLOUDFLARE_URL_PATTERN =
  /https:\/\/(?!(?:api|www)\.)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com\b/iu;

export const SandboxTunnelErrorReason = Schema.Literals([
  "invalid-input",
  "binary-missing",
  "unsupported-platform",
  "spawn-failed",
  "exited-before-ready",
  "startup-timeout",
  "cancelled",
]);
export type SandboxTunnelErrorReason = typeof SandboxTunnelErrorReason.Type;

export class SandboxTunnelError extends Schema.TaggedError<SandboxTunnelError>()(
  "SandboxTunnelError",
  {
    sandboxId: Schema.String,
    reason: SandboxTunnelErrorReason,
    exitCode: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const code = this.exitCode !== undefined ? ` (exit code ${this.exitCode})` : "";
    return `Quick tunnel for sandbox "${this.sandboxId}" failed: ${this.reason}${code}.`;
  }
}

export interface StartQuickTunnelInput {
  readonly sandboxId: string;
  readonly loopbackPort: number;
}

export interface ActiveSandboxTunnel {
  readonly sandboxId: string;
  readonly url: string;
  readonly pid: number;
  readonly loopbackPort: number;
}

interface TunnelEntry {
  readonly sandboxId: string;
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
  readonly urlDeferred: Deferred.Deferred<string, SandboxTunnelError>;
  readonly exited: Deferred.Deferred<number>;
  readonly ready: Ref.Ref<ActiveSandboxTunnel | null>;
}

export class SandboxTunnelManager extends Context.Service<
  SandboxTunnelManager,
  {
    readonly startQuickTunnel: (
      input: StartQuickTunnelInput,
    ) => Effect.Effect<ActiveSandboxTunnel, SandboxTunnelError>;
    readonly stopTunnel: (sandboxId: string) => Effect.Effect<void>;
    readonly getTunnel: (sandboxId: string) => Effect.Effect<ActiveSandboxTunnel | null>;
  }
>()("t3/sandbox/SandboxTunnelManager") {}

const stopEntry = (entry: TunnelEntry) =>
  Deferred.fail(
    entry.urlDeferred,
    new SandboxTunnelError({ sandboxId: entry.sandboxId, reason: "cancelled" }),
  ).pipe(
    Effect.andThen(
      entry.child.kill({ forceKillAfter: QUICK_TUNNEL_FORCE_KILL_AFTER }).pipe(Effect.ignore),
    ),
    Effect.andThen(Scope.close(entry.scope, Exit.void).pipe(Effect.ignore)),
  );

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const relayClient = yield* RelayClient.RelayClient;
  const env = yield* HostProcess.Environment;
  const managerScope = yield* Effect.scope;
  const entriesRef = yield* Ref.make<ReadonlyMap<string, TunnelEntry>>(new Map());
  const shuttingDownRef = yield* Ref.make(false);

  const detach = Effect.fnUntraced(function* (sandboxId: string) {
    return yield* Ref.modify(entriesRef, (current) => {
      const existing = current.get(sandboxId);
      if (!existing) return [null, current] as const;
      const next = new Map(current);
      next.delete(sandboxId);
      return [existing, next] as const;
    });
  });

  const detachIfSame = Effect.fnUntraced(function* (sandboxId: string, entry: TunnelEntry) {
    return yield* Ref.modify(entriesRef, (current) => {
      if (current.get(sandboxId) !== entry) return [false, current] as const;
      const next = new Map(current);
      next.delete(sandboxId);
      return [true, next] as const;
    });
  });

  const detachAndStop = Effect.fn("SandboxTunnelManager.detachAndStop")(function* (
    sandboxId: string,
  ) {
    const entry = yield* detach(sandboxId);
    if (entry) {
      yield* stopEntry(entry);
    }
  });

  const stopTunnel = Effect.fn("SandboxTunnelManager.stopTunnel")(function* (sandboxId: string) {
    const normalizedId = sandboxId.trim();
    if (normalizedId.length === 0) return;
    yield* detachAndStop(normalizedId);
  });

  const startQuickTunnel = Effect.fn("SandboxTunnelManager.startQuickTunnel")(function* (
    input: StartQuickTunnelInput,
  ) {
    const sandboxId = input.sandboxId.trim();
    if (
      sandboxId.length === 0 ||
      !Number.isInteger(input.loopbackPort) ||
      input.loopbackPort < 1 ||
      input.loopbackPort > 65_535
    ) {
      return yield* new SandboxTunnelError({
        sandboxId: sandboxId || "<empty>",
        reason: "invalid-input",
      });
    }

    if (yield* Ref.get(shuttingDownRef)) {
      return yield* new SandboxTunnelError({ sandboxId, reason: "cancelled" });
    }

    yield* detachAndStop(sandboxId);

    const executable = yield* relayClient.resolve;
    if (executable.status !== "available") {
      return yield* new SandboxTunnelError({
        sandboxId,
        reason: executable.status === "unsupported" ? "unsupported-platform" : "binary-missing",
      });
    }

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (yield* Ref.get(shuttingDownRef)) {
          return yield* new SandboxTunnelError({ sandboxId, reason: "cancelled" });
        }

        const tunnelScope = yield* Scope.make("sequential");
        const urlDeferred = yield* Deferred.make<string, SandboxTunnelError>();
        const exited = yield* Deferred.make<number>();
        const ready = yield* Ref.make<ActiveSandboxTunnel | null>(null);

        const child = yield* restore(
          spawner.spawn(
            ChildProcess.make(
              executable.executablePath,
              ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${input.loopbackPort}`],
              {
                detached: false,
                forceKillAfter: QUICK_TUNNEL_FORCE_KILL_AFTER,
                env: {
                  ...env,
                  // cloudflared exits at startup when GODEBUG names a setting its Go version removed.
                  GODEBUG: "",
                },
                shell: false,
                stdout: "pipe",
                stderr: "pipe",
              },
            ),
          ),
        ).pipe(
          Effect.provideService(Scope.Scope, tunnelScope),
          Effect.mapError(
            (cause) =>
              new SandboxTunnelError({
                sandboxId,
                reason: "spawn-failed",
                cause,
              }),
          ),
          Effect.onError(() => Scope.close(tunnelScope, Exit.void).pipe(Effect.ignore)),
        );

        const entry: TunnelEntry = {
          sandboxId,
          child,
          scope: tunnelScope,
          urlDeferred,
          exited,
          ready,
        };

        const previous = yield* Ref.modify(entriesRef, (current) => {
          const prev = current.get(sandboxId) ?? null;
          const next = new Map(current);
          next.set(sandboxId, entry);
          return [prev, next] as const;
        });
        if (previous) {
          yield* stopEntry(previous);
        }

        // Check after registering so a concurrent shutdown finalizer cannot miss this entry.
        if (yield* Ref.get(shuttingDownRef)) {
          yield* detachIfSame(sandboxId, entry);
          yield* stopEntry(entry);
          return yield* new SandboxTunnelError({ sandboxId, reason: "cancelled" });
        }

        yield* Effect.forkIn(
          restore(child.stdout.pipe(Stream.runDrain, Effect.ignore)),
          tunnelScope,
        );
        yield* Effect.forkIn(
          restore(
            child.stderr.pipe(
              Stream.decodeText(),
              Stream.splitLines,
              Stream.runForEach((line) => {
                const match = TRYCLOUDFLARE_URL_PATTERN.exec(line);
                return match ? Deferred.succeed(urlDeferred, match[0]) : Effect.void;
              }),
              Effect.ignore,
            ),
          ),
          tunnelScope,
        );
        yield* Effect.forkIn(
          restore(
            child.exitCode.pipe(
              Effect.flatMap((code) => {
                const numericCode = Number(code);
                return Deferred.succeed(exited, numericCode).pipe(
                  Effect.andThen(
                    Deferred.fail(
                      urlDeferred,
                      new SandboxTunnelError({
                        sandboxId,
                        reason: "exited-before-ready",
                        exitCode: numericCode,
                      }),
                    ),
                  ),
                  Effect.andThen(detachIfSame(sandboxId, entry)),
                  // Close from managerScope so this watcher does not interrupt itself mid-cleanup.
                  Effect.andThen(
                    Effect.forkIn(
                      Scope.close(tunnelScope, Exit.void).pipe(Effect.ignore),
                      managerScope,
                    ),
                  ),
                );
              }),
              Effect.ignore,
            ),
          ),
          tunnelScope,
        );

        const url = yield* restore(Deferred.await(urlDeferred)).pipe(
          Effect.timeoutOrElse({
            duration: QUICK_TUNNEL_STARTUP_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new SandboxTunnelError({
                  sandboxId,
                  reason: "startup-timeout",
                }),
              ),
          }),
          Effect.onError(() =>
            detachIfSame(sandboxId, entry).pipe(Effect.andThen(stopEntry(entry))),
          ),
        );

        if (yield* Deferred.isDone(exited)) {
          const exitCode = yield* Deferred.await(exited);
          yield* detachIfSame(sandboxId, entry);
          yield* stopEntry(entry);
          return yield* new SandboxTunnelError({
            sandboxId,
            reason: "exited-before-ready",
            exitCode,
          });
        }

        const stillCurrent = yield* Ref.get(entriesRef).pipe(
          Effect.map((current) => current.get(sandboxId) === entry),
        );
        if (!stillCurrent) {
          yield* stopEntry(entry);
          return yield* new SandboxTunnelError({ sandboxId, reason: "cancelled" });
        }

        const info: ActiveSandboxTunnel = {
          sandboxId,
          url,
          pid: Number(child.pid),
          loopbackPort: input.loopbackPort,
        };
        yield* Ref.set(ready, info);
        return info;
      }),
    );
  });

  const getTunnel = Effect.fn("SandboxTunnelManager.getTunnel")(function* (sandboxId: string) {
    const normalizedId = sandboxId.trim();
    if (normalizedId.length === 0) return null;
    const entries = yield* Ref.get(entriesRef);
    const entry = entries.get(normalizedId);
    return entry ? yield* Ref.get(entry.ready) : null;
  });

  yield* Effect.addFinalizer(() =>
    Ref.set(shuttingDownRef, true).pipe(
      Effect.andThen(Ref.getAndSet(entriesRef, new Map())),
      Effect.flatMap((entries) =>
        Effect.forEach(entries.values(), stopEntry, { concurrency: "unbounded", discard: true }),
      ),
    ),
  );

  return SandboxTunnelManager.of({
    startQuickTunnel,
    stopTunnel,
    getTunnel,
  });
});

export const layer = Layer.effect(SandboxTunnelManager, make);
