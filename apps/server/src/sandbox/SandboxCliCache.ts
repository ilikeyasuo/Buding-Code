// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Digest has no incremental streaming hash API.
import * as NodeCrypto from "node:crypto";
import { cliArchiveTarCommand, parseChecksums } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import {
  ANTIGRAVITY_CLI_MANIFEST_BASE,
  antigravityCliTarget,
  parseAntigravityCliRelease,
} from "../provider/antigravityCliRelease.ts";

const MANIFEST_TIMEOUT = Duration.seconds(10);
const DOWNLOAD_TIMEOUT = Duration.minutes(10);
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 500 * 1024 * 1024;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;
const INSTALL_RECORD_NAME = ".install-complete.json";
const CODEX_NPM_LATEST_URL = "https://registry.npmjs.org/@openai/codex/latest";
const CODEX_RELEASES_URL = "https://github.com/openai/codex/releases/download";
const CODEX_PINNED_LINUX_RELEASES = {
  arm64: {
    version: "0.166.0",
    target: "aarch64-unknown-linux-musl",
    url: "https://github.com/openai/codex/releases/download/rust-v0.166.0/codex-package-aarch64-unknown-linux-musl.tar.gz",
    sha256: "7821b77dda2e6283fb1f63f3165177a271da8833e857cf673c6ca1c9db3bfcc6",
  },
  x64: {
    version: "0.166.0",
    target: "x86_64-unknown-linux-musl",
    url: "https://github.com/openai/codex/releases/download/rust-v0.166.0/codex-package-x86_64-unknown-linux-musl.tar.gz",
    sha256: "1d44b28bc4ac9937d7d3532264baa68a507ce364956a0d4ebb856f331cdee254",
  },
} as const;
const decodeCodexNpmLatest = Schema.decodeUnknownOption(
  Schema.Struct({ version: Schema.String.check(Schema.isPattern(VERSION_PATTERN)) }),
);

const InstallRecord = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    arch: Schema.Literals(["x64", "arm64"]),
    sha512: Schema.optional(Schema.String),
    sha256: Schema.optional(Schema.String),
    executableName: Schema.String,
  }),
);
const decodeInstallRecord = Schema.decodeUnknownOption(InstallRecord);
const encodeInstallRecord = Schema.encodeSync(InstallRecord);

export const SandboxCliCacheStage = Schema.Literals([
  "validate",
  "manifest",
  "download",
  "verify-checksum",
  "extract",
  "activate",
]);
export type SandboxCliCacheStage = typeof SandboxCliCacheStage.Type;

export class SandboxCliCacheError extends Schema.TaggedError<SandboxCliCacheError>()(
  "SandboxCliCacheError",
  {
    stage: SandboxCliCacheStage,
    arch: Schema.String,
    version: Schema.optional(Schema.String),
    exitCode: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const version = this.version ? ` v${this.version}` : "";
    const code = this.exitCode !== undefined ? ` (exit code ${this.exitCode})` : "";
    return `Sandbox Antigravity CLI cache failed during ${this.stage} for linux/${this.arch}${version}${code}.`;
  }
}

const isSandboxCliCacheError = Schema.is(SandboxCliCacheError);

export interface EnsureAntigravityLinuxBinaryInput {
  readonly arch: "x64" | "arm64";
  readonly targetVersion?: string;
}

export interface CachedAntigravityBinary {
  readonly version: string;
  readonly arch: "x64" | "arm64";
  readonly executablePath: string;
  readonly currentLinkPath: string;
  readonly cliCacheMountDir: string;
  readonly antigravityCacheDir: string;
  readonly reused: boolean;
}

export interface EnsureCodexLinuxBinaryInput {
  readonly arch: "x64" | "arm64";
  readonly targetVersion?: string;
}

export interface CachedCodexBinary {
  readonly version: string;
  readonly arch: "x64" | "arm64";
  readonly executablePath: string;
  readonly currentLinkPath: string;
  readonly cliCacheMountDir: string;
  readonly codexCacheDir: string;
  readonly reused: boolean;
}

export class SandboxCliCache extends Context.Service<
  SandboxCliCache,
  {
    readonly cliCacheMountDir: string;
    readonly antigravityCacheDir: string;
    readonly codexCacheDir: string;
    readonly ensureAntigravityLinuxBinary: (
      input: EnsureAntigravityLinuxBinaryInput,
    ) => Effect.Effect<CachedAntigravityBinary, SandboxCliCacheError>;
    readonly ensureCodexLinuxBinary: (
      input: EnsureCodexLinuxBinaryInput,
    ) => Effect.Effect<CachedCodexBinary, SandboxCliCacheError>;
  }
>()("t3/sandbox/SandboxCliCache") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const gate = yield* Semaphore.make(1);

  const cliCacheMountDir = path.join(config.stateDir, "sandboxes", "cli-cache");
  const antigravityCacheDir = path.join(cliCacheMountDir, "antigravity");
  const currentLinkPath = path.join(antigravityCacheDir, "current");
  const codexCacheDir = path.join(cliCacheMountDir, "codex");
  const codexCurrentLinkPath = path.join(codexCacheDir, "current");
  const tarCommand = cliArchiveTarCommand(platform, environment);

  const isCachedVersionUsable = Effect.fnUntraced(function* (
    versionDir: string,
    version: string,
    arch: "x64" | "arm64",
    executableName: string,
  ) {
    const executablePath = path.join(versionDir, executableName);
    const stat = yield* fs.stat(executablePath).pipe(Effect.orElseSucceed(() => null));
    if (stat === null || stat.type !== "File" || (stat.mode & 0o111) === 0) return false;
    const recordPath = path.join(versionDir, INSTALL_RECORD_NAME);
    const recordText = yield* fs.readFileString(recordPath).pipe(Effect.orElseSucceed(() => null));
    if (recordText === null) return false;
    const decoded = decodeInstallRecord(recordText);
    return (
      Option.isSome(decoded) &&
      decoded.value.version === version &&
      decoded.value.arch === arch &&
      decoded.value.executableName === executableName
    );
  });

  const swapSymlink = Effect.fnUntraced(function* (
    cacheDir: string,
    linkPath: string,
    version: string,
    arch: "x64" | "arm64",
  ) {
    const existingTarget = yield* fs.readLink(linkPath).pipe(Effect.orElseSucceed(() => null));
    if (existingTarget === version) return;
    const tempLinkPath = path.join(cacheDir, `.current.${NodeCrypto.randomUUID()}.tmp`);
    // Relative target keeps `current` valid both on the host and inside the read-only /opt/bud-cli mount.
    yield* fs.symlink(version, tempLinkPath).pipe(
      Effect.andThen(fs.rename(tempLinkPath, linkPath)),
      Effect.onError(() => fs.remove(tempLinkPath).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new SandboxCliCacheError({
            stage: "activate",
            arch,
            version,
            cause,
          }),
      ),
    );
  });

  const swapCurrentSymlink = (version: string, arch: "x64" | "arm64") =>
    swapSymlink(antigravityCacheDir, currentLinkPath, version, arch);

  const ensureAntigravityLinuxBinary = Effect.fn("SandboxCliCache.ensureAntigravityLinuxBinary")(
    function* (input: EnsureAntigravityLinuxBinaryInput) {
      const target = antigravityCliTarget("linux", input.arch, false);
      if (target === null) {
        return yield* new SandboxCliCacheError({ stage: "validate", arch: input.arch });
      }
      if (input.targetVersion !== undefined && !VERSION_PATTERN.test(input.targetVersion)) {
        return yield* new SandboxCliCacheError({
          stage: "validate",
          arch: input.arch,
          version: input.targetVersion,
        });
      }

      yield* fs
        .makeDirectory(antigravityCacheDir, { recursive: true })
        .pipe(
          Effect.mapError(
            (cause) => new SandboxCliCacheError({ stage: "activate", arch: input.arch, cause }),
          ),
        );

      if (input.targetVersion !== undefined) {
        const versionDir = path.join(antigravityCacheDir, input.targetVersion);
        if (
          yield* isCachedVersionUsable(versionDir, input.targetVersion, input.arch, "antigravity")
        ) {
          yield* swapCurrentSymlink(input.targetVersion, input.arch);
          return {
            version: input.targetVersion,
            arch: input.arch,
            executablePath: path.join(versionDir, "antigravity"),
            currentLinkPath,
            cliCacheMountDir,
            antigravityCacheDir,
            reused: true,
          };
        }
      }

      const manifestUrl = `${ANTIGRAVITY_CLI_MANIFEST_BASE}/${target}.json`;
      const asset = yield* Effect.scoped(
        httpClient.get(manifestUrl).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) => response.json),
          Effect.map((json) => parseAntigravityCliRelease(json, "linux", input.arch, false)),
        ),
      ).pipe(
        Effect.timeout(MANIFEST_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new SandboxCliCacheError({
              stage: "manifest",
              arch: input.arch,
              ...(input.targetVersion ? { version: input.targetVersion } : {}),
              cause,
            }),
        ),
      );
      if (
        asset === null ||
        asset.format !== "tar.gz" ||
        (input.targetVersion !== undefined && asset.version !== input.targetVersion)
      ) {
        return yield* new SandboxCliCacheError({
          stage: "manifest",
          arch: input.arch,
          ...(input.targetVersion ? { version: input.targetVersion } : {}),
        });
      }

      const versionDir = path.join(antigravityCacheDir, asset.version);
      const executablePath = path.join(versionDir, asset.executable.name);
      if (
        yield* isCachedVersionUsable(versionDir, asset.version, input.arch, asset.executable.name)
      ) {
        yield* swapCurrentSymlink(asset.version, input.arch);
        return {
          version: asset.version,
          arch: input.arch,
          executablePath,
          currentLinkPath,
          cliCacheMountDir,
          antigravityCacheDir,
          reused: true,
        };
      }

      const stagingDir = path.join(
        antigravityCacheDir,
        `.staging-${asset.version}-${NodeCrypto.randomUUID()}`,
      );
      let stagingMoved = false;
      yield* Effect.acquireUseRelease(
        fs.makeDirectory(stagingDir, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new SandboxCliCacheError({
                stage: "download",
                arch: input.arch,
                version: asset.version,
                cause,
              }),
          ),
        ),
        () =>
          Effect.gen(function* () {
            const archivePath = path.join(stagingDir, "archive.tar.gz");
            const hash = NodeCrypto.createHash("sha512");
            let downloadedBytes = 0;

            yield* Effect.scoped(
              httpClient.get(asset.url).pipe(
                Effect.flatMap(HttpClientResponse.filterStatusOk),
                Effect.flatMap((response) =>
                  response.stream.pipe(
                    Stream.tap((chunk) =>
                      Effect.gen(function* () {
                        downloadedBytes += chunk.byteLength;
                        if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
                          return yield* new SandboxCliCacheError({
                            stage: "download",
                            arch: input.arch,
                            version: asset.version,
                          });
                        }
                        hash.update(chunk);
                      }),
                    ),
                    Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
                  ),
                ),
              ),
            ).pipe(
              Effect.timeout(DOWNLOAD_TIMEOUT),
              Effect.mapError((cause) =>
                isSandboxCliCacheError(cause)
                  ? cause
                  : new SandboxCliCacheError({
                      stage: "download",
                      arch: input.arch,
                      version: asset.version,
                      cause,
                    }),
              ),
            );

            if (hash.digest("hex") !== asset.sha512) {
              return yield* new SandboxCliCacheError({
                stage: "verify-checksum",
                arch: input.arch,
                version: asset.version,
              });
            }

            const [listOutput, detailOutput] = yield* Effect.all([
              spawner.string(
                ChildProcess.make(tarCommand, ["-tzf", archivePath], { shell: false }),
              ),
              spawner.string(
                ChildProcess.make(tarCommand, ["-tvzf", archivePath], { shell: false }),
              ),
            ]).pipe(
              Effect.mapError(
                (cause) =>
                  new SandboxCliCacheError({
                    stage: "extract",
                    arch: input.arch,
                    version: asset.version,
                    cause,
                  }),
              ),
            );
            if (
              listOutput.trim() !== asset.executable.name ||
              detailOutput.trim().split(/\r?\n/u).length !== 1 ||
              !detailOutput.startsWith("-")
            ) {
              return yield* new SandboxCliCacheError({
                stage: "extract",
                arch: input.arch,
                version: asset.version,
              });
            }

            const stagedExecutablePath = path.join(stagingDir, asset.executable.name);
            yield* Effect.scoped(
              Effect.gen(function* () {
                const child = yield* spawner.spawn(
                  ChildProcess.make(tarCommand, ["-xOzf", archivePath, asset.executable.name], {
                    shell: false,
                    stdout: "pipe",
                    stderr: "pipe",
                  }),
                );
                let extractedBytes = 0;
                const [, , exitCode] = yield* Effect.all(
                  [
                    child.stdout.pipe(
                      Stream.tap((chunk) =>
                        Effect.gen(function* () {
                          extractedBytes += chunk.byteLength;
                          if (extractedBytes > MAX_EXECUTABLE_BYTES) {
                            return yield* new SandboxCliCacheError({
                              stage: "extract",
                              arch: input.arch,
                              version: asset.version,
                            });
                          }
                        }),
                      ),
                      Stream.run(fs.sink(stagedExecutablePath, { flag: "wx", mode: 0o755 })),
                    ),
                    child.stderr.pipe(Stream.runDrain),
                    child.exitCode,
                  ],
                  { concurrency: "unbounded" },
                );
                if (Number(exitCode) !== 0 || extractedBytes === 0) {
                  return yield* new SandboxCliCacheError({
                    stage: "extract",
                    arch: input.arch,
                    version: asset.version,
                    exitCode: Number(exitCode),
                  });
                }
              }),
            ).pipe(
              Effect.mapError((cause) =>
                isSandboxCliCacheError(cause)
                  ? cause
                  : new SandboxCliCacheError({
                      stage: "extract",
                      arch: input.arch,
                      version: asset.version,
                      cause,
                    }),
              ),
            );

            // Explicit chmod guards against restrictive process umasks stripping execute bits.
            yield* fs.chmod(stagedExecutablePath, 0o755).pipe(
              Effect.mapError(
                (cause) =>
                  new SandboxCliCacheError({
                    stage: "extract",
                    arch: input.arch,
                    version: asset.version,
                    cause,
                  }),
              ),
            );
            yield* fs.remove(archivePath).pipe(
              Effect.mapError(
                (cause) =>
                  new SandboxCliCacheError({
                    stage: "extract",
                    arch: input.arch,
                    version: asset.version,
                    cause,
                  }),
              ),
            );
            yield* fs
              .writeFileString(
                path.join(stagingDir, INSTALL_RECORD_NAME),
                encodeInstallRecord({
                  version: asset.version,
                  arch: input.arch,
                  sha512: asset.sha512,
                  executableName: asset.executable.name,
                }),
                { flag: "wx", mode: 0o600 },
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new SandboxCliCacheError({
                      stage: "extract",
                      arch: input.arch,
                      version: asset.version,
                      cause,
                    }),
                ),
              );

            const hasExisting = yield* fs
              .exists(versionDir)
              .pipe(Effect.orElseSucceed(() => false));
            if (hasExisting) {
              const backupDir = path.join(
                antigravityCacheDir,
                `.backup-${asset.version}-${NodeCrypto.randomUUID()}`,
              );
              yield* fs.rename(versionDir, backupDir).pipe(
                Effect.mapError(
                  (cause) =>
                    new SandboxCliCacheError({
                      stage: "activate",
                      arch: input.arch,
                      version: asset.version,
                      cause,
                    }),
                ),
              );
              yield* fs.rename(stagingDir, versionDir).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    stagingMoved = true;
                  }),
                ),
                Effect.onError(() => fs.rename(backupDir, versionDir).pipe(Effect.ignore)),
                Effect.andThen(fs.remove(backupDir, { recursive: true }).pipe(Effect.ignore)),
                Effect.mapError(
                  (cause) =>
                    new SandboxCliCacheError({
                      stage: "activate",
                      arch: input.arch,
                      version: asset.version,
                      cause,
                    }),
                ),
              );
            } else {
              yield* fs.rename(stagingDir, versionDir).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    stagingMoved = true;
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new SandboxCliCacheError({
                      stage: "activate",
                      arch: input.arch,
                      version: asset.version,
                      cause,
                    }),
                ),
              );
            }
            yield* swapCurrentSymlink(asset.version, input.arch);
          }),
        () =>
          stagingMoved
            ? Effect.void
            : fs.remove(stagingDir, { recursive: true }).pipe(Effect.ignore),
      );

      return {
        version: asset.version,
        arch: input.arch,
        executablePath,
        currentLinkPath,
        cliCacheMountDir,
        antigravityCacheDir,
        reused: false,
      };
    },
    gate.withPermits(1),
  );

  const lookupCodexRelease = Effect.fnUntraced(function* (
    arch: "x64" | "arm64",
    targetVersion?: string,
  ) {
    const target = arch === "arm64" ? "aarch64-unknown-linux-musl" : "x86_64-unknown-linux-musl";
    const fileName = `codex-package-${target}.tar.gz`;
    const lookupVersion = Effect.fnUntraced(function* (version: string) {
      const releaseUrl = `${CODEX_RELEASES_URL}/rust-v${version}`;
      const checksumsText = yield* Effect.scoped(
        httpClient.get(`${releaseUrl}/codex-package_SHA256SUMS`).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) => response.text),
        ),
      ).pipe(Effect.timeout(MANIFEST_TIMEOUT));
      const sha256 = parseChecksums(checksumsText).get(fileName);
      if (!sha256) return null;
      return {
        version,
        target,
        url: `${releaseUrl}/${fileName}`,
        sha256,
      };
    });

    if (targetVersion !== undefined) {
      const matched = yield* lookupVersion(targetVersion).pipe(Effect.orElseSucceed(() => null));
      if (matched !== null) return matched;
    }

    const latestVersion = yield* Effect.scoped(
      httpClient.get(CODEX_NPM_LATEST_URL).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.map((json) => decodeCodexNpmLatest(json)),
      ),
    ).pipe(
      Effect.timeout(MANIFEST_TIMEOUT),
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isSome(latestVersion)) {
      const latestAsset = yield* lookupVersion(latestVersion.value.version).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (latestAsset !== null) return latestAsset;
    }

    return CODEX_PINNED_LINUX_RELEASES[arch];
  });

  const ensureCodexLinuxBinary = Effect.fn("SandboxCliCache.ensureCodexLinuxBinary")(function* (
    input: EnsureCodexLinuxBinaryInput,
  ) {
    if (input.targetVersion !== undefined && !VERSION_PATTERN.test(input.targetVersion)) {
      return yield* new SandboxCliCacheError({
        stage: "validate",
        arch: input.arch,
        version: input.targetVersion,
      });
    }

    yield* fs
      .makeDirectory(codexCacheDir, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new SandboxCliCacheError({ stage: "activate", arch: input.arch, cause }),
        ),
      );

    const codexRelExe = path.join("bin", "codex");
    if (input.targetVersion !== undefined) {
      const versionDir = path.join(codexCacheDir, input.targetVersion);
      if (yield* isCachedVersionUsable(versionDir, input.targetVersion, input.arch, codexRelExe)) {
        yield* swapSymlink(codexCacheDir, codexCurrentLinkPath, input.targetVersion, input.arch);
        return {
          version: input.targetVersion,
          arch: input.arch,
          executablePath: path.join(versionDir, codexRelExe),
          currentLinkPath: codexCurrentLinkPath,
          cliCacheMountDir,
          codexCacheDir,
          reused: true,
        };
      }
    }

    const asset = yield* lookupCodexRelease(input.arch, input.targetVersion);
    const versionDir = path.join(codexCacheDir, asset.version);
    const executablePath = path.join(versionDir, codexRelExe);

    if (yield* isCachedVersionUsable(versionDir, asset.version, input.arch, codexRelExe)) {
      yield* swapSymlink(codexCacheDir, codexCurrentLinkPath, asset.version, input.arch);
      return {
        version: asset.version,
        arch: input.arch,
        executablePath,
        currentLinkPath: codexCurrentLinkPath,
        cliCacheMountDir,
        codexCacheDir,
        reused: true,
      };
    }

    const stagingDir = path.join(
      codexCacheDir,
      `.staging-${asset.version}-${NodeCrypto.randomUUID()}`,
    );
    let stagingMoved = false;

    yield* Effect.ensuring(
      Effect.gen(function* () {
        yield* fs.makeDirectory(stagingDir, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new SandboxCliCacheError({
                stage: "extract",
                arch: input.arch,
                version: asset.version,
                cause,
              }),
          ),
        );
        const archivePath = path.join(stagingDir, "codex.tar.gz");
        const hasher = NodeCrypto.createHash("sha256");
        let downloadedBytes = 0;

        yield* Effect.scoped(
          httpClient.get(asset.url).pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap((response) =>
              response.stream.pipe(
                Stream.tap((chunk) =>
                  Effect.gen(function* () {
                    downloadedBytes += chunk.byteLength;
                    if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
                      return yield* new SandboxCliCacheError({
                        stage: "download",
                        arch: input.arch,
                        version: asset.version,
                        cause: new Error("Codex archive exceeded maximum allowed size."),
                      });
                    }
                    hasher.update(chunk);
                  }),
                ),
                Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
              ),
            ),
          ),
        ).pipe(
          Effect.timeout(DOWNLOAD_TIMEOUT),
          Effect.mapError((cause) =>
            isSandboxCliCacheError(cause)
              ? cause
              : new SandboxCliCacheError({
                  stage: "download",
                  arch: input.arch,
                  version: asset.version,
                  cause,
                }),
          ),
        );

        const actualSha256 = hasher.digest("hex");
        if (actualSha256 !== asset.sha256) {
          return yield* new SandboxCliCacheError({
            stage: "verify-checksum",
            arch: input.arch,
            version: asset.version,
            cause: new Error(
              `SHA-256 mismatch for Codex ${asset.version}: expected ${asset.sha256}, got ${actualSha256}.`,
            ),
          });
        }

        const extractExit = yield* spawner
          .exitCode(ChildProcess.make(tarCommand, ["-xzf", archivePath, "-C", stagingDir]))
          .pipe(
            Effect.mapError(
              (cause) =>
                new SandboxCliCacheError({
                  stage: "extract",
                  arch: input.arch,
                  version: asset.version,
                  cause,
                }),
            ),
          );
        if (extractExit !== 0) {
          return yield* new SandboxCliCacheError({
            stage: "extract",
            arch: input.arch,
            version: asset.version,
            exitCode: extractExit,
          });
        }

        yield* fs.remove(archivePath, { force: true }).pipe(Effect.ignore);
        const stagedExe = path.join(stagingDir, codexRelExe);
        const exeStat = yield* fs.stat(stagedExe).pipe(Effect.orElseSucceed(() => null));
        if (exeStat === null || exeStat.type !== "File" || Number(exeStat.size) === 0) {
          return yield* new SandboxCliCacheError({
            stage: "extract",
            arch: input.arch,
            version: asset.version,
            cause: new Error("Extracted Codex archive did not contain bin/codex."),
          });
        }
        yield* fs.chmod(stagedExe, 0o755).pipe(Effect.ignore);

        yield* fs
          .writeFileString(
            path.join(stagingDir, INSTALL_RECORD_NAME),
            encodeInstallRecord({
              version: asset.version,
              arch: input.arch,
              sha256: asset.sha256,
              executableName: codexRelExe,
            }),
            { flag: "wx", mode: 0o600 },
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SandboxCliCacheError({
                  stage: "extract",
                  arch: input.arch,
                  version: asset.version,
                  cause,
                }),
            ),
          );

        const hasExisting = yield* fs.exists(versionDir).pipe(Effect.orElseSucceed(() => false));
        if (hasExisting) {
          const backupDir = path.join(
            codexCacheDir,
            `.backup-${asset.version}-${NodeCrypto.randomUUID()}`,
          );
          yield* fs.rename(versionDir, backupDir).pipe(
            Effect.mapError(
              (cause) =>
                new SandboxCliCacheError({
                  stage: "activate",
                  arch: input.arch,
                  version: asset.version,
                  cause,
                }),
            ),
          );
          yield* fs.rename(stagingDir, versionDir).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                stagingMoved = true;
              }),
            ),
            Effect.onError(() => fs.rename(backupDir, versionDir).pipe(Effect.ignore)),
            Effect.andThen(fs.remove(backupDir, { recursive: true }).pipe(Effect.ignore)),
            Effect.mapError(
              (cause) =>
                new SandboxCliCacheError({
                  stage: "activate",
                  arch: input.arch,
                  version: asset.version,
                  cause,
                }),
            ),
          );
        } else {
          yield* fs.rename(stagingDir, versionDir).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                stagingMoved = true;
              }),
            ),
            Effect.mapError(
              (cause) =>
                new SandboxCliCacheError({
                  stage: "activate",
                  arch: input.arch,
                  version: asset.version,
                  cause,
                }),
            ),
          );
        }
        yield* swapSymlink(codexCacheDir, codexCurrentLinkPath, asset.version, input.arch);
      }),
      Effect.suspend(() =>
        stagingMoved ? Effect.void : fs.remove(stagingDir, { recursive: true }).pipe(Effect.ignore),
      ),
    );

    return {
      version: asset.version,
      arch: input.arch,
      executablePath,
      currentLinkPath: codexCurrentLinkPath,
      cliCacheMountDir,
      codexCacheDir,
      reused: false,
    };
  }, gate.withPermits(1));

  return SandboxCliCache.of({
    cliCacheMountDir,
    antigravityCacheDir,
    codexCacheDir,
    ensureAntigravityLinuxBinary,
    ensureCodexLinuxBinary,
  });
});

export const layer = Layer.effect(SandboxCliCache, make);
