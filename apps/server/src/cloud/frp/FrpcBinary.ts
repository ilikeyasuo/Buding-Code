import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";

import { relayUrlConfig } from "../publicConfig.ts";

const FRPC_VERSION = "0.65.0";
const FRPC_PATH_ENV_NAME = "T3CODE_FRPC_PATH";

/** SHA-256 values from the release's `frp_sha256_checksums.txt`. */
const FRPC_RELEASE_ASSETS: Readonly<
  Record<string, { readonly name: string; readonly sha256: string }>
> = {
  "darwin-arm64": {
    name: "frp_0.65.0_darwin_arm64",
    sha256: "bce3badaf40cf5d3811c9eae593f3b24833bf7cb13b8b7c3f9453e94af45ded1",
  },
  "darwin-x64": {
    name: "frp_0.65.0_darwin_amd64",
    sha256: "83dcf7617c61bef0087cb771e99fd16d749203c16dd6bbf47efb15ce617dc471",
  },
  "linux-x64": {
    name: "frp_0.65.0_linux_amd64",
    sha256: "52ced8c5fdf772f48a9909da4c10c7568c061861946ac9af7a86eeaf14b7e6d5",
  },
  "linux-arm64": {
    name: "frp_0.65.0_linux_arm64",
    sha256: "d3e2be696d70b8e8dc475a81b8b5e4089f3a2acde5e42e47d6fc020fe3ddb180",
  },
  "win32-x64": {
    name: "frp_0.65.0_windows_amd64",
    sha256: "5885bff09604e719e429698f800f89379f3910f07490ca1f7d8a7f7a40970eda",
  },
};

export class FrpcInstallError extends Schema.TaggedError<FrpcInstallError>()("FrpcInstallError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const isFrpcInstallError = Schema.is(FrpcInstallError);

export class FrpcBinary extends Context.Service<
  FrpcBinary,
  {
    /** Path to a runnable frpc, downloading the pinned release on first use. */
    readonly resolve: Effect.Effect<string, FrpcInstallError>;
  }
>()("t3/cloud/frp/FrpcBinary") {}

const make = Effect.fn("FrpcBinary.make")(function* (options: { readonly baseDir: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const installLock = yield* Semaphore.make(1);
  const asset = FRPC_RELEASE_ASSETS[`${platform}-${arch}`];
  const executableName = platform === "win32" ? "frpc.exe" : "frpc";
  const managedPath = path.join(
    options.baseDir,
    "tools",
    "frpc",
    FRPC_VERSION,
    `${platform}-${arch}`,
    executableName,
  );

  const failed = (message: string) => (cause: unknown) => new FrpcInstallError({ message, cause });

  const run = Effect.fn("FrpcBinary.run")(function* (command: string, args: ReadonlyArray<string>) {
    const exitCode = yield* spawner
      .spawn(ChildProcess.make(command, args, { shell: false, stdout: "ignore", stderr: "ignore" }))
      .pipe(
        Effect.flatMap((child) => child.exitCode),
        Effect.scoped,
      );
    if (Number(exitCode) !== 0) {
      return yield* new FrpcInstallError({ message: `${command} exited with ${exitCode}` });
    }
  });

  const install = Effect.gen(function* () {
    if (asset === undefined) {
      return yield* new FrpcInstallError({
        message: `No frpc release for ${platform}-${arch}; set ${FRPC_PATH_ENV_NAME}.`,
      });
    }
    const archiveName = `${asset.name}.${platform === "win32" ? "zip" : "tar.gz"}`;
    const relayUrl = yield* Config.option(relayUrlConfig).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const urls = [
      ...(Option.isSome(relayUrl) ? [`${relayUrl.value}/downloads/frp/${archiveName}`] : []),
      `https://github.com/fatedier/frp/releases/download/v${FRPC_VERSION}/${archiveName}`,
    ];
    const downloadFrom = (url: string) =>
      httpClient.execute(HttpClientRequest.get(url)).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.arrayBuffer),
        Effect.scoped,
        Effect.timeout("5 minutes"),
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.mapError(failed(`Could not download frpc from ${url}.`)),
      );
    const bytes = yield* Effect.firstSuccessOf(urls.map(downloadFrom));
    const actual = Hex.encode(
      new Uint8Array(
        yield* digest
          .digest(Digest.sha256, bytes)
          .pipe(Effect.mapError(failed("Could not hash the frpc download."))),
      ),
    );
    if (actual !== asset.sha256) {
      return yield* new FrpcInstallError({
        message: `The frpc download did not match its pinned checksum (${actual}).`,
      });
    }
    const managedDir = path.dirname(managedPath);
    yield* fs.makeDirectory(managedDir, { recursive: true });
    const tempDir = yield* fs.makeTempDirectoryScoped({
      directory: managedDir,
      prefix: ".install-",
    });
    const archivePath = path.join(tempDir, archiveName);
    yield* fs.writeFile(archivePath, bytes);
    // bsdtar on macOS and Windows reads zip as well as gzip.
    yield* run("tar", ["-xf", archivePath, "-C", tempDir]);
    const extracted = path.join(tempDir, asset.name, executableName);
    if (platform !== "win32") yield* fs.chmod(extracted, 0o755);
    const staged = `${managedPath}.${yield* random.uuidV4()}.tmp`;
    yield* fs.rename(extracted, staged);
    yield* fs.rename(staged, managedPath);
    yield* Effect.logInfo("Installed frpc", { version: FRPC_VERSION, path: managedPath });
    return managedPath;
  }).pipe(
    Effect.scoped,
    Effect.catchIf(
      (cause) => !isFrpcInstallError(cause),
      (cause) => Effect.fail(new FrpcInstallError({ message: "Could not install frpc.", cause })),
    ),
  );

  const resolve = Effect.gen(function* () {
    const override = yield* Config.option(Config.String(FRPC_PATH_ENV_NAME)).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    if (Option.isSome(override) && override.value.trim().length > 0) {
      const overridePath = override.value.trim();
      if (yield* fs.exists(overridePath).pipe(Effect.orElseSucceed(() => false))) {
        return overridePath;
      }
      return yield* new FrpcInstallError({
        message: `${FRPC_PATH_ENV_NAME} points to a missing file: ${overridePath}`,
      });
    }
    if (yield* fs.exists(managedPath).pipe(Effect.orElseSucceed(() => false))) return managedPath;
    return yield* installLock.withPermit(
      fs.exists(managedPath).pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((exists) => (exists ? Effect.succeed(managedPath) : install)),
      ),
    );
  });

  return FrpcBinary.of({ resolve });
});

export const layer = (options: { readonly baseDir: string }) =>
  Layer.effect(FrpcBinary, make(options));

const frpcRelayClient = {
  status: "available",
  executablePath: "frpc",
  source: "managed",
  version: FRPC_VERSION,
} as const satisfies RelayClient.AvailableRelayClient;

/**
 * Self-hosted relays tunnel through frpc, which the frp runtime downloads when the tunnel
 * starts, so linking must not ask for cloudflared. Stands in for it in those builds.
 */
export const layerRelayClientStandIn = Layer.succeed(
  RelayClient.RelayClient,
  RelayClient.RelayClient.of({
    resolve: Effect.succeed(frpcRelayClient),
    install: Effect.succeed(frpcRelayClient),
    installWithProgress: Effect.fn("FrpcBinary.installRelayClientStandIn")(() =>
      Effect.succeed(frpcRelayClient),
    ),
    pruneManagedVersions: Effect.void,
  }),
);
