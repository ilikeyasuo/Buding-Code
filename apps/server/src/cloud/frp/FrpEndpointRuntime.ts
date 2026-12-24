import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import {
  decodeFrpConnectorToken,
  FRP_SECRET_META,
  FRP_TUNNEL_ID_META,
  type FrpConnectorToken,
} from "@t3tools/shared/frpConnectorToken";
import { formatHostForUrl } from "@t3tools/shared/hostClassification";
import { isLoopbackHost } from "@t3tools/shared/preview";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as ManagedLimits from "../../policy/managedLimits.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import type {
  CloudManagedEndpointRecoveryRequest,
  CloudManagedEndpointRuntime,
  CloudManagedEndpointRuntimeStatus,
  ConnectorFacts,
} from "../ManagedEndpointRuntime.ts";
import * as RelayClientLedger from "../RelayClientLedger.ts";
import * as FrpcBinary from "./FrpcBinary.ts";

const RESTART_BACKOFF_BASE = Duration.seconds(1);
const RESTART_BACKOFF_MAX = Duration.minutes(1);

interface ActiveFrpc {
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
  readonly configKey: string;
  readonly config: RelayManagedEndpointRuntimeConfig;
  readonly token: FrpConnectorToken;
  readonly connected: Ref.Ref<boolean>;
}

const tomlString = (value: string) => JSON.stringify(value);

/**
 * frpc retries logins itself, and the explicit heartbeat lets the relay's frps plugin
 * drop a revoked tunnel: frpc skips heartbeats over its default multiplexed transport.
 */
export function renderFrpcConfig(token: FrpConnectorToken): string {
  return [
    `serverAddr = ${tomlString(token.serverAddr)}`,
    `serverPort = ${token.serverPort}`,
    "loginFailExit = false",
    `log.to = "console"`,
    `log.level = "info"`,
    "transport.heartbeatInterval = 30",
    "transport.heartbeatTimeout = 90",
    `metadatas.${FRP_TUNNEL_ID_META} = ${tomlString(token.tunnelId)}`,
    `metadatas.${FRP_SECRET_META} = ${tomlString(token.secret)}`,
    "",
    "[[proxies]]",
    `name = ${tomlString(`t3-${token.tunnelId}`)}`,
    `type = "http"`,
    `subdomain = ${tomlString(token.subdomain)}`,
    `localIP = ${tomlString(token.localHost)}`,
    `localPort = ${token.localPort}`,
    // The relay's HTTPS front end terminates TLS and frps resets X-Forwarded-Proto to http;
    // DPoP proofs, OAuth and cookies need the public https URL.
    `requestHeaders.set.x-forwarded-proto = "https"`,
    "",
  ].join("\n");
}

type FrpcOutput = "connected" | "rejected" | "disconnected" | "other";

export function classifyFrpcOutput(line: string): FrpcOutput {
  if (line.includes("start proxy success")) return "connected";
  if (line.includes("unknown or revoked tunnel")) return "rejected";
  if (/connect to server error|try to connect to server|control writer is closing/u.test(line)) {
    return "disconnected";
  }
  return "other";
}

const configKeyOf = (config: RelayManagedEndpointRuntimeConfig) => config.connectorToken;

export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const frpc = yield* FrpcBinary.FrpcBinary;
  const ledger = yield* RelayClientLedger.RelayClientLedger;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const configPath = path.join(serverConfig.stateDir, "frpc", "frpc.toml");
  const connectAllowed = ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy);

  const activeRef = yield* Ref.make<ActiveFrpc | null>(null);
  const desiredConfigKeyRef = yield* Ref.make<string | null>(null);
  const connectedOrConfiguredAtRef = yield* Ref.make(0);
  const tunnelWanted = yield* SubscriptionRef.make(false);
  const restartDelay = yield* Ref.make<Duration.Duration>(Duration.zero);
  const recoveryRequests = yield* Queue.sliding<CloudManagedEndpointRecoveryRequest>(1);
  let nextRejection = yield* Deferred.make<void>();
  let pending: CloudManagedEndpointRecoveryRequest | undefined;
  const offerRecovery = (config: RelayManagedEndpointRuntimeConfig, rejected = false) =>
    Effect.sync(() => {
      if (rejected) {
        Deferred.doneUnsafe(nextRejection, Effect.void);
        nextRejection = Deferred.makeUnsafe<void>();
      }
      pending = {
        config,
        tunnelRejected:
          rejected ||
          (pending?.tunnelRejected === true && configKeyOf(pending.config) === configKeyOf(config)),
        nextRejection: Deferred.await(nextRejection),
      };
      Queue.offerUnsafe(recoveryRequests, pending);
    });
  const tunnelConnections = yield* Queue.sliding<void>(1);
  const readinessChanges = yield* Queue.sliding<void>(1);
  const reconcileLock = yield* Semaphore.make(1);
  const runtimeScope = yield* Effect.scope;

  const stopActive = Effect.gen(function* () {
    const active = yield* Ref.getAndSet(activeRef, null);
    if (active === null) return;
    yield* Scope.close(active.scope, Exit.void).pipe(Effect.ignore);
    yield* Queue.offer(readinessChanges, undefined);
    yield* Effect.logInfo("frpc stopped", { pid: Number(active.child.pid) });
  });

  const observeOutput = (active: ActiveFrpc) => {
    let recoveryRequested = false;
    return active.child.all.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.map((line) => line.replaceAll(active.token.secret, "<redacted>").trim()),
      Stream.filter((line) => line.length > 0),
      Stream.runForEach((line) => {
        switch (classifyFrpcOutput(line)) {
          case "connected":
            return Ref.set(active.connected, true).pipe(
              Effect.andThen(
                Clock.currentTimeMillis.pipe(
                  Effect.flatMap((now) =>
                    Ref.update(connectedOrConfiguredAtRef, (at) => Math.max(at, now)),
                  ),
                ),
              ),
              Effect.andThen(Ref.set(restartDelay, Duration.zero)),
              Effect.andThen(Queue.offer(tunnelConnections, undefined)),
              Effect.andThen(Queue.offer(readinessChanges, undefined)),
              Effect.andThen(
                Effect.logInfo("frpc tunnel connected", { hostname: active.token.hostname }),
              ),
            );
          case "rejected":
            return Ref.set(active.connected, false).pipe(
              Effect.andThen(Queue.offer(readinessChanges, undefined)),
              Effect.andThen(
                recoveryRequested
                  ? Effect.void
                  : Effect.sync(() => {
                      recoveryRequested = true;
                    }).pipe(
                      Effect.andThen(
                        Effect.logWarning("The relay refused this tunnel; requesting a new one"),
                      ),
                      Effect.andThen(offerRecovery(active.config, true)),
                    ),
              ),
            );
          case "disconnected":
            return Ref.set(active.connected, false).pipe(
              Effect.andThen(Queue.offer(readinessChanges, undefined)),
              Effect.andThen(Effect.logDebug("frpc", { output: line })),
            );
          case "other":
            return Effect.logDebug("frpc", { output: line });
        }
      }),
      Effect.ignore,
    );
  };

  const start = Effect.fn("FrpEndpointRuntime.start")(function* (
    config: RelayManagedEndpointRuntimeConfig,
    token: FrpConnectorToken,
  ) {
    const failed = (
      failure: "unsupported-platform" | "not-installed" | "spawn-failed",
      reason: string,
    ): CloudManagedEndpointRuntimeStatus => ({
      status: "failed",
      providerKind: config.providerKind,
      failure,
      reason,
      ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
    });
    const executable = yield* frpc.resolve.pipe(Effect.result);
    if (executable._tag === "Failure") {
      return failed("not-installed", executable.failure.message);
    }
    yield* fs
      .makeDirectory(path.dirname(configPath), { recursive: true, mode: 0o700 })
      .pipe(Effect.orDie);
    yield* fs
      .writeFileString(configPath, renderFrpcConfig(token), { mode: 0o600 })
      .pipe(Effect.orDie);

    const scope = yield* Scope.make("sequential");
    let forget: Effect.Effect<void> = Effect.void;
    yield* Scope.addFinalizer(
      scope,
      Effect.suspend(() => forget),
    );
    const child = yield* spawner
      .spawn(
        ChildProcess.make(executable.success, ["-c", configPath], {
          detached: false,
          forceKillAfter: Duration.seconds(5),
          shell: false,
          stdout: "pipe",
          stderr: "pipe",
        }),
      )
      .pipe(Effect.provideService(Scope.Scope, scope), Effect.result);
    if (child._tag === "Failure") {
      yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
      return failed("spawn-failed", String(child.failure));
    }
    forget = yield* ledger.track(Number(child.success.pid));
    const active: ActiveFrpc = {
      child: child.success,
      scope,
      configKey: configKeyOf(config),
      config,
      token,
      connected: yield* Ref.make(false),
    };
    yield* Ref.set(activeRef, active);
    yield* Effect.forkIn(observeOutput(active), scope);
    yield* Effect.forkIn(supervise(active), runtimeScope);
    yield* Effect.logInfo("frpc started", {
      pid: Number(child.success.pid),
      hostname: token.hostname,
    });
    return {
      status: "running",
      providerKind: "cloudflare_tunnel",
      pid: Number(child.success.pid),
      ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
    } satisfies CloudManagedEndpointRuntimeStatus;
  });

  /** Restarts frpc after an unexpected exit, backing off while it keeps exiting. */
  const supervise: (active: ActiveFrpc) => Effect.Effect<void> = Effect.fn(
    "FrpEndpointRuntime.supervise",
  )(function* (active: ActiveFrpc) {
    yield* active.child.exitCode.pipe(Effect.ignore);
    const delay = yield* Ref.modify(restartDelay, (current) => {
      const next = Duration.isZero(current)
        ? RESTART_BACKOFF_BASE
        : Duration.min(Duration.times(current, 2), RESTART_BACKOFF_MAX);
      return [next, next];
    });
    yield* Effect.sleep(delay);
    yield* reconcileLock.withPermit(
      Effect.gen(function* () {
        const current = yield* Ref.get(activeRef);
        if (current?.child.pid !== active.child.pid) return;
        yield* Effect.logWarning("frpc exited; restarting it", { pid: Number(active.child.pid) });
        yield* stopActive;
        yield* start(active.config, active.token);
      }),
    );
  });

  const applyConfig = Effect.fn("FrpEndpointRuntime.applyConfig")(function* (
    requested: RelayManagedEndpointRuntimeConfig | null,
  ) {
    const config = connectAllowed ? requested : null;
    return yield* reconcileLock.withPermit(
      Effect.gen(function* () {
        const nextKey = config === null ? null : configKeyOf(config);
        const previousKey = yield* Ref.getAndSet(desiredConfigKeyRef, nextKey);
        if (previousKey !== nextKey) {
          yield* Ref.set(connectedOrConfiguredAtRef, yield* Clock.currentTimeMillis);
        }
        yield* SubscriptionRef.set(tunnelWanted, config !== null);
        if (config === null) {
          yield* stopActive;
          return { status: "disabled" } satisfies CloudManagedEndpointRuntimeStatus;
        }
        const token = decodeFrpConnectorToken(config.connectorToken);
        if (token === null || !isLoopbackHost(token.localHost)) {
          yield* stopActive;
          return {
            status: "failed",
            providerKind: config.providerKind,
            failure: "spawn-failed",
            reason: "The relay sent an unusable frp connector token.",
          } satisfies CloudManagedEndpointRuntimeStatus;
        }
        const active = yield* Ref.get(activeRef);
        if (active?.configKey === configKeyOf(config)) {
          const running = yield* active.child.isRunning.pipe(Effect.orElseSucceed(() => false));
          if (running) {
            return {
              status: "running",
              providerKind: "cloudflare_tunnel",
              pid: Number(active.child.pid),
              ...(config.tunnelId ? { tunnelId: config.tunnelId } : {}),
            } satisfies CloudManagedEndpointRuntimeStatus;
          }
        }
        yield* stopActive;
        yield* Ref.set(restartDelay, Duration.zero);
        return yield* start(config, token);
      }),
    );
  });

  const inspectConnector = Effect.gen(function* () {
    const active = yield* Ref.get(activeRef);
    if (active === null) return null;
    if (!(yield* active.child.isRunning.pipe(Effect.orElseSucceed(() => false)))) return null;
    return {
      pid: Number(active.child.pid),
      readyConnections: (yield* Ref.get(active.connected)) ? 1 : 0,
      hostname: active.token.hostname,
      origin: `http://${formatHostForUrl(active.token.localHost)}:${active.token.localPort}`,
      protocol: null,
      connectedOrConfiguredAt: Ref.get(connectedOrConfiguredAtRef),
    } satisfies ConnectorFacts;
  });

  const restartConnector = Effect.fn("FrpEndpointRuntime.restartConnector")(function* (
    pid: number,
    stillDead: Effect.Effect<boolean>,
  ) {
    const active = yield* Ref.get(activeRef);
    if (active === null || Number(active.child.pid) !== pid || !(yield* stillDead)) return false;
    return yield* active.child.kill({ forceKillAfter: Duration.seconds(5) }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  yield* Effect.addFinalizer(() => stopActive);

  return {
    applyConfig,
    inspectConnector,
    isActive: Ref.get(activeRef).pipe(Effect.map((active) => active !== null)),
    readinessChanged: Stream.fromQueue(readinessChanges),
    recoveryRequests: Stream.fromQueue(recoveryRequests).pipe(
      Stream.tap((request) =>
        Effect.sync(() => {
          if (pending === request) pending = undefined;
        }),
      ),
    ),
    requestRecovery: Effect.fn("FrpEndpointRuntime.requestRecovery")(function* (
      config: RelayManagedEndpointRuntimeConfig,
    ) {
      yield* offerRecovery(config);
    }),
    restartConnector,
    tunnelConnected: Stream.fromQueue(tunnelConnections),
    tunnelWanted: SubscriptionRef.changes(tunnelWanted),
  } satisfies Omit<CloudManagedEndpointRuntime["Service"], "withLinkStateLock"> & {
    readonly isActive: Effect.Effect<boolean>;
  };
});
