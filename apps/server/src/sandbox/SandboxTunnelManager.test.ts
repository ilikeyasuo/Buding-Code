import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as SandboxTunnelManager from "./SandboxTunnelManager.ts";

const unusedHttpClient = HttpClient.make(() => Effect.die("unused"));

const makeVersionProbeHandle = () =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.succeed({
      _tag: "Exited" as const,
      code: ChildProcessSpawner.ExitCode(0),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(
      new TextEncoder().encode(`cloudflared version ${RelayClient.CLOUDFLARED_VERSION}\n`),
    ),
    stderr: Stream.empty,
    all: Stream.make(
      new TextEncoder().encode(`cloudflared version ${RelayClient.CLOUDFLARED_VERSION}\n`),
    ),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const makeRelayClientLayer = (available: boolean, env: Record<string, string>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const arch = yield* HostProcess.Architecture;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sandbox-tunnel-relay-" });
      if (available) {
        const executablePath = path.join(
          baseDir,
          "tools",
          "cloudflared",
          RelayClient.CLOUDFLARED_VERSION,
          `${platform}-${arch}`,
          platform === "win32" ? "cloudflared.exe" : "cloudflared",
        );
        yield* fs.makeDirectory(path.dirname(executablePath), { recursive: true });
        yield* fs.writeFileString(executablePath, "", { mode: 0o755 });
      }
      const probeSpawner = ChildProcessSpawner.make(() =>
        available
          ? Effect.succeed(makeVersionProbeHandle())
          : Effect.succeed(
              ChildProcessSpawner.makeHandle({
                ...makeVersionProbeHandle(),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
                stdout: Stream.empty,
                all: Stream.empty,
              }),
            ),
      );
      return RelayClient.layerCloudflared({ baseDir }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, probeSpawner),
            Layer.succeed(HttpClient.HttpClient, unusedHttpClient),
          ),
        ),
      );
    }),
  ).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provide(Layer.succeed(HostProcess.Environment, env)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    Layer.orDie,
  );

const makeManager = (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly relayAvailable?: boolean;
}) => {
  const env: Record<string, string> =
    input.relayAvailable === false
      ? { T3CODE_CLOUDFLARED_PATH: "/nonexistent/cloudflared", PATH: "" }
      : {};
  return Effect.gen(function* () {
    const context = yield* Layer.build(
      SandboxTunnelManager.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
            makeRelayClientLayer(input.relayAvailable ?? true, env),
          ),
        ),
      ),
    );
    return yield* Effect.service(SandboxTunnelManager.SandboxTunnelManager).pipe(
      Effect.provide(context),
    );
  }).pipe(
    Effect.provideService(HostProcess.Environment, env),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};

describe("SandboxTunnelManager", () => {
  it.effect(
    "parses trycloudflare URL from stderr and terminates process with SIGKILL fallback on stopTunnel",
    () =>
      Effect.gen(function* () {
        const capturedArgs: Array<ReadonlyArray<string>> = [];
        const killOptions: Array<Parameters<ChildProcessSpawner.ChildProcessHandle["kill"]>[0]> =
          [];
        const exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        const stderrText = [
          "2026-12-25T10:00:00Z INF Checking https://api.trycloudflare.com and https://www.trycloudflare.com",
          "2026-12-25T10:00:01Z INF |  https://foo-bar.trycloudflare.com  |",
          "",
        ].join("\n");

        const spawner = ChildProcessSpawner.make((command) => {
          if (command._tag === "StandardCommand") {
            capturedArgs.push(
              command.args.map((arg) => (Redacted.isRedacted(arg) ? Redacted.value(arg) : arg)),
            );
          }
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(777),
              exitCode: Deferred.await(exit),
              exitStatus: Deferred.await(exit).pipe(
                Effect.map((code) => ({ _tag: "Exited" as const, code })),
              ),
              isRunning: Deferred.isDone(exit).pipe(Effect.map((done) => !done)),
              kill: (options) =>
                Effect.gen(function* () {
                  killOptions.push(options);
                  // Simulate cloudflared ignoring SIGTERM and only exiting after forceKillAfter.
                  if (options?.forceKillAfter !== undefined) {
                    yield* Effect.sleep(options.forceKillAfter);
                    yield* Deferred.succeed(exit, ChildProcessSpawner.ExitCode(137));
                  }
                }),
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.make(new TextEncoder().encode(stderrText)),
              all: Stream.make(new TextEncoder().encode(stderrText)),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        });

        const manager = yield* makeManager({ spawner });
        const tunnel = yield* manager.startQuickTunnel({
          sandboxId: "sb-1",
          loopbackPort: 43123,
        });

        expect(tunnel).toEqual({
          sandboxId: "sb-1",
          url: "https://foo-bar.trycloudflare.com",
          pid: 777,
          loopbackPort: 43123,
        });
        expect(capturedArgs).toEqual([
          ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:43123"],
        ]);
        expect(yield* manager.getTunnel("  sb-1  ")).toEqual(tunnel);

        const stopFiber = yield* manager
          .stopTunnel("  sb-1  ")
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust(Duration.seconds(10));
        yield* Fiber.join(stopFiber);

        expect(killOptions.some((options) => options?.forceKillAfter !== undefined)).toBe(true);
        expect(yield* Deferred.isDone(exit)).toBe(true);
        expect(yield* manager.getTunnel("sb-1")).toBeNull();
      }),
  );

  it.effect("surfaces missing-binary error cleanly without spawning", () =>
    Effect.gen(function* () {
      let spawned = false;
      const spawner = ChildProcessSpawner.make(() => {
        spawned = true;
        return Effect.die("should not spawn");
      });

      const manager = yield* makeManager({
        spawner,
        relayAvailable: false,
      });
      const exit = yield* manager
        .startQuickTunnel({ sandboxId: "sb-missing", loopbackPort: 43124 })
        .pipe(Effect.exit);

      expect(spawned).toBe(false);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const failure = exit.cause.reasons.find((r) => r._tag === "Fail");
        expect(
          failure?._tag === "Fail" &&
            (failure.error as SandboxTunnelManager.SandboxTunnelError).reason,
        ).toBe("binary-missing");
      }
    }),
  );

  it.effect(
    "times out and kills the child process when cloudflared never prints a tunnel URL",
    () =>
      Effect.gen(function* () {
        let killed = false;
        const spawned = yield* Deferred.make<void>();
        const exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        const spawner = ChildProcessSpawner.make(() =>
          Deferred.succeed(spawned, undefined).pipe(
            Effect.as(
              ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(888),
                exitCode: Deferred.await(exit),
                exitStatus: Deferred.await(exit).pipe(
                  Effect.map((code) => ({ _tag: "Exited" as const, code })),
                ),
                isRunning: Deferred.isDone(exit).pipe(Effect.map((done) => !done)),
                kill: () =>
                  Effect.sync(() => {
                    killed = true;
                  }).pipe(
                    Effect.andThen(Deferred.succeed(exit, ChildProcessSpawner.ExitCode(143))),
                    Effect.asVoid,
                  ),
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.empty,
                stderr: Stream.make(new TextEncoder().encode("INF Starting quick tunnel\n")),
                all: Stream.make(new TextEncoder().encode("INF Starting quick tunnel\n")),
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              }),
            ),
          ),
        );

        const manager = yield* makeManager({ spawner });
        const startFiber = yield* manager
          .startQuickTunnel({ sandboxId: "sb-timeout", loopbackPort: 43125 })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(spawned);
        yield* TestClock.adjust(Duration.seconds(31));
        const result = yield* Fiber.join(startFiber).pipe(Effect.exit);

        expect(killed).toBe(true);
        expect(Exit.isFailure(result)).toBe(true);
        if (Exit.isFailure(result)) {
          const failure = result.cause.reasons.find((r) => r._tag === "Fail");
          expect(
            failure?._tag === "Fail" &&
              (failure.error as SandboxTunnelManager.SandboxTunnelError).reason,
          ).toBe("startup-timeout");
        }
        expect(yield* manager.getTunnel("sb-timeout")).toBeNull();
      }),
  );

  it.effect(
    "does not block other sandboxes or stopTunnel while another tunnel is starting up",
    () =>
      Effect.gen(function* () {
        const sb1Spawned = yield* Deferred.make<void>();
        const sb1Exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        const sb2Exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        let sb1Killed = false;

        const spawner = ChildProcessSpawner.make((command) => {
          const urlArg =
            command._tag === "StandardCommand"
              ? command.args
                  .map((arg) => (Redacted.isRedacted(arg) ? Redacted.value(arg) : arg))
                  .at(-1)
              : undefined;
          const isSb1 = urlArg === "http://127.0.0.1:43201";
          const exit = isSb1 ? sb1Exit : sb2Exit;
          const stderrText = isSb1
            ? "INF waiting for quick tunnel\n"
            : "INF | https://second-sandbox.trycloudflare.com |\n";
          return (isSb1 ? Deferred.succeed(sb1Spawned, undefined) : Effect.void).pipe(
            Effect.as(
              ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(isSb1 ? 901 : 902),
                exitCode: Deferred.await(exit),
                exitStatus: Deferred.await(exit).pipe(
                  Effect.map((code) => ({ _tag: "Exited" as const, code })),
                ),
                isRunning: Deferred.isDone(exit).pipe(Effect.map((done) => !done)),
                kill: () =>
                  Effect.sync(() => {
                    if (isSb1) sb1Killed = true;
                  }).pipe(
                    Effect.andThen(Deferred.succeed(exit, ChildProcessSpawner.ExitCode(143))),
                    Effect.asVoid,
                  ),
                unref: Effect.succeed(Effect.void),
                stdin: Sink.drain,
                stdout: Stream.empty,
                stderr: Stream.make(new TextEncoder().encode(stderrText)),
                all: Stream.make(new TextEncoder().encode(stderrText)),
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
              }),
            ),
          );
        });

        const manager = yield* makeManager({ spawner });
        const sb1Fiber = yield* manager
          .startQuickTunnel({ sandboxId: "sb-1", loopbackPort: 43201 })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(sb1Spawned);

        const sb2Tunnel = yield* manager.startQuickTunnel({
          sandboxId: "sb-2",
          loopbackPort: 43202,
        });
        expect(sb2Tunnel.url).toBe("https://second-sandbox.trycloudflare.com");

        yield* manager.stopTunnel("sb-1");
        const sb1Result = yield* Fiber.join(sb1Fiber).pipe(Effect.exit);
        expect(sb1Killed).toBe(true);
        expect(Exit.isFailure(sb1Result)).toBe(true);
        if (Exit.isFailure(sb1Result)) {
          const failure = sb1Result.cause.reasons.find((r) => r._tag === "Fail");
          expect(
            failure?._tag === "Fail" &&
              (failure.error as SandboxTunnelManager.SandboxTunnelError).reason,
          ).toBe("cancelled");
        }

        // Unexpected exit of sb-2 clears getTunnel cleanly.
        yield* Deferred.succeed(sb2Exit, ChildProcessSpawner.ExitCode(1));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(yield* manager.getTunnel("sb-2")).toBeNull();
      }),
  );
});
