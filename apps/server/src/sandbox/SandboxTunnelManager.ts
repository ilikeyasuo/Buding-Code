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
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// Match ManagedEndpointRuntime: cloudflared on a half-open HTTP/2 socket can ignore SIGTERM.
const QUICK_TUNNEL_FORCE_KILL_AFTER = Duration.seconds(5);
const QUICK_TUNNEL_STARTUP_TIMEOUT = Duration.seconds(30);
const TRYCLOUDFLARE_URL_PATTERN =
  /https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com\b/iu;

export const SandboxTunnelErrorReason = Schema.Literals([
  "invalid-input",
  "binary-missing",
  "unsupported-platform",
  "spawn-failed",
  "exited-before-ready",
  "startup-timeout",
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
  readonly info: ActiveSandboxTunnel;
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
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
  entry.child
    .kill({ forceKillAfter: QUICK_TUNNEL_FORCE_KILL_AFTER })
    .pipe(Effect.ignore, Effect.andThen(Scope.close(entry.scope, Exit.void).pipe(Effect.ignore)));

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const relayClient = yield* RelayClient.RelayClient;
  const env = yield* HostProcess.Environment;
  const entriesRef = yield* Ref.make<ReadonlyMap<string, TunnelEntry>>(new Map());
  const semaphore = yield* Semaphore.make(1);

  const detachAndStop = Effect.fn("SandboxTunnelManager.detachAndStop")(function* (
    sandboxId: string,
  ) {
    const entry = yield* Ref.modify(entriesRef, (current) => {
      const existing = current.get(sandboxId);
      if (!existing) return [null, current] as const;
      const next = new Map(current);
      next.delete(sandboxId);
      return [existing, next] as const;
    });
    if (entry) {
      yield* stopEntry(entry);
    }
  });

  const stopTunnel = Effect.fn("SandboxTunnelManager.stopTunnel")(function* (sandboxId: string) {
    yield* detachAndStop(sandboxId);
  }, semaphore.withPermits(1));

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

    yield* detachAndStop(sandboxId);

    const executable = yield* relayClient.resolve;
    if (executable.status !== "available") {
      return yield* new SandboxTunnelError({
        sandboxId,
        reason: executable.status === "unsupported" ? "unsupported-platform" : "binary-missing",
      });
    }

    const tunnelScope = yield* Scope.make("sequential");
    const urlDeferred = yield* Deferred.make<string, SandboxTunnelError>();
    const child = yield* spawner
      .spawn(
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
      )
      .pipe(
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

    yield* Effect.forkIn(child.stdout.pipe(Stream.runDrain, Effect.ignore), tunnelScope);
    yield* Effect.forkIn(
      child.stderr.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => {
          const match = TRYCLOUDFLARE_URL_PATTERN.exec(line);
          return match ? Deferred.succeed(urlDeferred, match[0]) : Effect.void;
        }),
        Effect.ignore,
      ),
      tunnelScope,
    );
    yield* Effect.forkIn(
      child.exitCode.pipe(
        Effect.flatMap((code) =>
          Deferred.fail(
            urlDeferred,
            new SandboxTunnelError({
              sandboxId,
              reason: "exited-before-ready",
              exitCode: Number(code),
            }),
          ).pipe(
            Effect.andThen(
              Ref.update(entriesRef, (current) => {
                const existing = current.get(sandboxId);
                if (!existing || existing.child !== child) return current;
                const next = new Map(current);
                next.delete(sandboxId);
                return next;
              }),
            ),
          ),
        ),
        Effect.ignore,
      ),
      tunnelScope,
    );

    const url = yield* Deferred.await(urlDeferred).pipe(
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
        child
          .kill({ forceKillAfter: QUICK_TUNNEL_FORCE_KILL_AFTER })
          .pipe(
            Effect.ignore,
            Effect.andThen(Scope.close(tunnelScope, Exit.void).pipe(Effect.ignore)),
          ),
      ),
    );

    const info: ActiveSandboxTunnel = {
      sandboxId,
      url,
      pid: Number(child.pid),
      loopbackPort: input.loopbackPort,
    };
    yield* Ref.update(entriesRef, (current) => {
      const next = new Map(current);
      next.set(sandboxId, { info, child, scope: tunnelScope });
      return next;
    });
    return info;
  }, semaphore.withPermits(1));

  const getTunnel = Effect.fn("SandboxTunnelManager.getTunnel")(function* (sandboxId: string) {
    const entries = yield* Ref.get(entriesRef);
    return entries.get(sandboxId)?.info ?? null;
  });

  yield* Effect.addFinalizer(() =>
    semaphore.withPermits(1)(
      Ref.getAndSet(entriesRef, new Map()).pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(entries.values(), stopEntry, { concurrency: "unbounded", discard: true }),
        ),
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
