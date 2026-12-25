import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const SANDBOX_LABEL_KEY = "bud.sandbox.id";
export const SANDBOX_CONTAINER_PORT = 3773;
export const DEFAULT_SANDBOX_IMAGE = "bud-sandbox:node22-bookworm-slim";
export const SANDBOX_CONTAINER_PATHS = {
  t3Home: "/var/lib/bud-sandbox",
  userdata: "/var/lib/bud-sandbox/userdata",
  home: "/var/lib/bud-sandbox/userdata/home",
  codexHome: "/var/lib/bud-sandbox/userdata/home/.codex",
  adminTokenFile: "/var/lib/bud-sandbox/userdata/.sandbox-admin-token",
  workspaces: "/workspaces",
  toolchains: "/var/lib/bud-sandbox/toolchains",
  cliCache: "/opt/bud-cli",
} as const;

const REQUIRED_CONTAINER_ENV: ReadonlyArray<readonly [string, string]> = [
  ["SSL_CERT_FILE", "/etc/ssl/certs/ca-certificates.crt"],
  ["AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1"],
  ["AGY_ACP_FORCE_FILE_STORAGE", "1"],
  ["AGY_CLI_DISABLE_AUTO_UPDATE", "true"],
  ["SSH_CONNECTION", "127.0.0.1 0 127.0.0.1 0"],
  ["HOME", SANDBOX_CONTAINER_PATHS.home],
  ["CODEX_HOME", SANDBOX_CONTAINER_PATHS.codexHome],
  ["T3CODE_HOME", SANDBOX_CONTAINER_PATHS.t3Home],
  ["T3CODE_HOST", "0.0.0.0"],
  ["T3CODE_PORT", String(SANDBOX_CONTAINER_PORT)],
  ["T3CODE_NO_BROWSER", "1"],
  ["MISE_DATA_DIR", SANDBOX_CONTAINER_PATHS.toolchains],
  ["T3_SANDBOX_WORKSPACES_ROOT", SANDBOX_CONTAINER_PATHS.workspaces],
];
const REQUIRED_CONTAINER_ENV_KEYS = new Set(REQUIRED_CONTAINER_ENV.map(([key]) => key));

const DOCKER_COMMAND_TIMEOUT = Duration.seconds(30);
const DOCKER_BUILD_TIMEOUT = Duration.minutes(15);
const DOCKER_HEALTH_TIMEOUT = Duration.seconds(10);

export const DockerCliErrorCategory = Schema.Literals([
  "invalid-input",
  "forbidden-mount",
  "image-missing",
  "missing-binary",
  "command-failed",
  "parse-failed",
  "timeout",
]);
export type DockerCliErrorCategory = typeof DockerCliErrorCategory.Type;

export class DockerCliError extends Schema.TaggedError<DockerCliError>()("DockerCliError", {
  operation: Schema.String,
  category: DockerCliErrorCategory,
  target: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const target = this.target ? ` (${this.target})` : "";
    const code = this.exitCode !== undefined ? ` with exit code ${this.exitCode}` : "";
    return `Docker operation "${this.operation}" failed: ${this.category}${target}${code}.`;
  }
}

export type DockerHealthStatus =
  | {
      readonly available: true;
      readonly serverVersion: string;
    }
  | {
      readonly available: false;
      readonly reason: "missing-binary" | "daemon-unavailable" | "command-failed";
      readonly exitCode?: number;
    };

export interface SandboxContainerMounts {
  readonly userdataDir: string;
  readonly workspacesDir: string;
  readonly toolchainsDir: string;
  readonly cliCacheDir: string;
}

export interface SandboxContainerSpec {
  readonly sandboxId: string;
  readonly containerName: string;
  readonly loopbackPort: number;
  readonly mounts: SandboxContainerMounts;
  readonly image?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly command?: ReadonlyArray<string>;
}

export interface SandboxContainerRef {
  readonly containerId: string;
  readonly containerName: string;
  readonly sandboxId: string;
}

export interface InspectedSandboxContainer {
  readonly containerId: string;
  readonly containerName: string;
  readonly sandboxId: string;
  readonly image: string;
  readonly state: string;
  readonly status: string;
  readonly ports: string;
}

const DockerPsRow = Schema.fromJsonString(
  Schema.Struct({
    ID: Schema.String,
    Names: Schema.String,
    Image: Schema.String,
    State: Schema.String,
    Status: Schema.String,
    Ports: Schema.String,
    Labels: Schema.String,
  }),
);
const decodeDockerPsRow = Schema.decodeUnknownOption(DockerPsRow);

export class DockerCliAdapter extends Context.Service<
  DockerCliAdapter,
  {
    readonly checkHealth: () => Effect.Effect<DockerHealthStatus, DockerCliError>;
    readonly ensureImage: (options?: {
      readonly image?: string;
      readonly contextDir?: string;
      readonly dockerfilePath?: string;
      readonly dockerfileDir?: string;
    }) => Effect.Effect<{ readonly image: string; readonly built: boolean }, DockerCliError>;
    readonly createAndStartContainer: (
      spec: SandboxContainerSpec,
    ) => Effect.Effect<SandboxContainerRef, DockerCliError>;
    readonly stopContainer: (name: string) => Effect.Effect<void, DockerCliError>;
    readonly restartContainer: (name: string) => Effect.Effect<void, DockerCliError>;
    readonly removeContainer: (
      name: string,
      options?: { readonly force?: boolean },
    ) => Effect.Effect<void, DockerCliError>;
    readonly inspectSandboxContainers: () => Effect.Effect<
      ReadonlyArray<InspectedSandboxContainer>,
      DockerCliError
    >;
  }
>()("t3/sandbox/DockerCliAdapter") {}

function isEnoent(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("_tag" in error && error._tag === "NotFound") return true;
  if ("code" in error && error.code === "ENOENT") return true;
  if ("reason" in error) return isEnoent(error.reason);
  if ("cause" in error) return isEnoent(error.cause);
  return false;
}

function isNotFoundOrNotSymlink(error: unknown): boolean {
  if (isEnoent(error)) return true;
  if (typeof error !== "object" || error === null) return false;
  if ("_tag" in error && error._tag === "InvalidArgument") return true;
  if ("code" in error && (error.code === "EINVAL" || error.code === "ENOTDIR")) return true;
  if ("reason" in error) return isNotFoundOrNotSymlink(error.reason);
  if ("cause" in error) return isNotFoundOrNotSymlink(error.cause);
  return false;
}

const MAX_SYMLINK_DEPTH = 16;

function validateIdentifier(
  operation: string,
  value: string,
  label: string,
): Effect.Effect<string, DockerCliError> {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-") || /\s/u.test(trimmed)) {
    return Effect.fail(
      new DockerCliError({
        operation,
        category: "invalid-input",
        target: label,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

function isHttpProxyUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isDisallowedEnvKey(key: string): boolean {
  return /socks|all_proxy/iu.test(key) || REQUIRED_CONTAINER_ENV_KEYS.has(key);
}

function resolveProxyEnv(hostEnv: NodeJS.ProcessEnv): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  const httpProxy = hostEnv["HTTP_PROXY"]?.trim() || hostEnv["http_proxy"]?.trim();
  if (httpProxy && isHttpProxyUrl(httpProxy)) {
    entries.push(["HTTP_PROXY", httpProxy]);
  }
  const httpsProxy = hostEnv["HTTPS_PROXY"]?.trim() || hostEnv["https_proxy"]?.trim();
  if (httpsProxy && isHttpProxyUrl(httpsProxy)) {
    entries.push(["HTTPS_PROXY", httpsProxy]);
  }
  return entries;
}

function isSameOrInside(path: Path.Path, candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function isInsideSandboxesSubtree(path: Path.Path, candidate: string, root: string): boolean {
  const sandboxesRoot = path.join(root, "sandboxes");
  const relative = path.relative(sandboxesRoot, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function extractSandboxLabel(labels: string): string | null {
  for (const part of labels.split(",")) {
    const prefix = `${SANDBOX_LABEL_KEY}=`;
    if (part.startsWith(prefix)) {
      const value = part.slice(prefix.length).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnv = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;

  const resolveForCheck = Effect.fnUntraced(function* (
    mountName: string,
    target: string,
    depth = 0,
  ): Effect.fn.Return<string, DockerCliError> {
    if (depth > MAX_SYMLINK_DEPTH) {
      return yield* new DockerCliError({
        operation: "create-container",
        category: "forbidden-mount",
        target: mountName,
      });
    }
    let cursor = path.resolve(target);
    const missing: Array<string> = [];
    while (true) {
      const realAttempt = yield* fs.realPath(cursor).pipe(Effect.result);
      if (realAttempt._tag === "Success") {
        return missing.length === 0
          ? realAttempt.success
          : path.join(realAttempt.success, ...missing);
      }
      if (!isEnoent(realAttempt.failure)) {
        return yield* new DockerCliError({
          operation: "create-container",
          category: "forbidden-mount",
          target: mountName,
          cause: realAttempt.failure,
        });
      }
      // Follow dangling symlinks so targets inside forbidden directories are still rejected.
      const linkAttempt = yield* fs.readLink(cursor).pipe(Effect.result);
      if (linkAttempt._tag === "Success") {
        const resolvedLink = path.isAbsolute(linkAttempt.success)
          ? linkAttempt.success
          : path.resolve(path.dirname(cursor), linkAttempt.success);
        const nextTarget =
          missing.length === 0 ? resolvedLink : path.join(resolvedLink, ...missing);
        return yield* resolveForCheck(mountName, nextTarget, depth + 1);
      }
      if (!isNotFoundOrNotSymlink(linkAttempt.failure)) {
        return yield* new DockerCliError({
          operation: "create-container",
          category: "forbidden-mount",
          target: mountName,
          cause: linkAttempt.failure,
        });
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return path.resolve(target);
      }
      missing.unshift(path.basename(cursor));
      cursor = parent;
    }
  });

  const assertSafeMountPath = Effect.fnUntraced(function* (mountName: string, rawPath: string) {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0 || trimmed.includes(",") || !path.isAbsolute(trimmed)) {
      return yield* new DockerCliError({
        operation: "create-container",
        category: "forbidden-mount",
        target: mountName,
      });
    }
    const resolved = yield* resolveForCheck(mountName, trimmed);
    const resolvedHome = yield* resolveForCheck(mountName, homeDir);
    const strictForbidden = [
      path.join(resolvedHome, ".ssh"),
      path.join(resolvedHome, ".gitconfig"),
      path.join(resolvedHome, ".gemini"),
    ];
    for (const forbidden of strictForbidden) {
      if (isSameOrInside(path, resolved, forbidden) || isSameOrInside(path, forbidden, resolved)) {
        return yield* new DockerCliError({
          operation: "create-container",
          category: "forbidden-mount",
          target: mountName,
        });
      }
    }
    // Production ServerConfig.stateDir lives under ~/.t3/userdata, so only sandbox subdirectories there are allowed.
    const liveUserdataRoots = [
      path.join(resolvedHome, ".t3", "userdata"),
      path.join(resolvedHome, ".bud", "userdata"),
    ];
    for (const root of liveUserdataRoots) {
      if (
        isSameOrInside(path, root, resolved) ||
        (isSameOrInside(path, resolved, root) && !isInsideSandboxesSubtree(path, resolved, root))
      ) {
        return yield* new DockerCliError({
          operation: "create-container",
          category: "forbidden-mount",
          target: mountName,
        });
      }
    }
    return resolved;
  });

  const runDocker = Effect.fnUntraced(function* (
    operation: string,
    args: ReadonlyArray<string>,
    options?: { readonly timeout?: Duration.Duration; readonly target?: string },
  ) {
    const timeout = options?.timeout ?? DOCKER_COMMAND_TIMEOUT;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner
          .spawn(
            ChildProcess.make("docker", args, {
              shell: false,
              stdout: "pipe",
              stderr: "pipe",
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new DockerCliError({
                  operation,
                  category: isEnoent(cause) ? "missing-binary" : "command-failed",
                  ...(options?.target ? { target: options.target } : {}),
                  cause,
                }),
            ),
          );
        const [stdoutChunks, , exitCode] = yield* Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            handle.stderr.pipe(Stream.runDrain),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new DockerCliError({
                operation,
                category: "command-failed",
                ...(options?.target ? { target: options.target } : {}),
                cause,
              }),
          ),
        );
        return {
          exitCode: Number(exitCode),
          stdout: stdoutChunks.trim(),
        };
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            new DockerCliError({
              operation,
              category: "timeout",
              ...(options?.target ? { target: options.target } : {}),
            }),
          ),
      }),
    );
  });

  const checkHealth = Effect.fn("DockerCliAdapter.checkHealth")(function* () {
    const result = yield* runDocker("health", ["info", "--format", "{{.ServerVersion}}"], {
      timeout: DOCKER_HEALTH_TIMEOUT,
    }).pipe(
      Effect.catchTags({
        DockerCliError: (error) =>
          error.category === "missing-binary"
            ? Effect.succeed({
                available: false as const,
                reason: "missing-binary" as const,
              })
            : Effect.fail(error),
      }),
    );
    if ("available" in result) return result;
    if (result.exitCode !== 0 || result.stdout.length === 0) {
      return {
        available: false as const,
        reason: "daemon-unavailable" as const,
        exitCode: result.exitCode,
      };
    }
    return {
      available: true as const,
      serverVersion: result.stdout,
    };
  });

  const ensureImage = Effect.fn("DockerCliAdapter.ensureImage")(function* (options?: {
    readonly image?: string;
    readonly contextDir?: string;
    readonly dockerfilePath?: string;
    readonly dockerfileDir?: string;
  }) {
    const image = yield* validateIdentifier(
      "ensure-image",
      options?.image ?? DEFAULT_SANDBOX_IMAGE,
      "image",
    );
    const inspect = yield* runDocker("ensure-image", ["image", "inspect", image], {
      target: image,
    });
    if (inspect.exitCode === 0) {
      return { image, built: false };
    }
    if (!options?.contextDir && !options?.dockerfileDir) {
      return yield* new DockerCliError({
        operation: "ensure-image",
        category: "image-missing",
        target: image,
      });
    }
    const contextDir = path.resolve(options.contextDir ?? options.dockerfileDir!);
    const dockerfilePath =
      options.dockerfilePath !== undefined
        ? path.resolve(contextDir, options.dockerfilePath)
        : options.dockerfileDir !== undefined
          ? path.join(path.resolve(options.dockerfileDir), "Dockerfile")
          : path.join(contextDir, "infra", "sandbox", "Dockerfile");
    const build = yield* runDocker(
      "ensure-image",
      ["build", "-t", image, "-f", dockerfilePath, contextDir],
      {
        timeout: DOCKER_BUILD_TIMEOUT,
        target: image,
      },
    );
    if (build.exitCode !== 0) {
      return yield* new DockerCliError({
        operation: "ensure-image",
        category: "command-failed",
        target: image,
        exitCode: build.exitCode,
      });
    }
    return { image, built: true };
  });

  const createAndStartContainer = Effect.fn("DockerCliAdapter.createAndStartContainer")(function* (
    spec: SandboxContainerSpec,
  ) {
    const sandboxId = yield* validateIdentifier("create-container", spec.sandboxId, "sandboxId");
    const containerName = yield* validateIdentifier(
      "create-container",
      spec.containerName,
      "containerName",
    );
    const image = yield* validateIdentifier(
      "create-container",
      spec.image ?? DEFAULT_SANDBOX_IMAGE,
      "image",
    );
    if (
      !Number.isInteger(spec.loopbackPort) ||
      spec.loopbackPort < 1 ||
      spec.loopbackPort > 65_535
    ) {
      return yield* new DockerCliError({
        operation: "create-container",
        category: "invalid-input",
        target: "loopbackPort",
      });
    }

    const [userdataDir, workspacesDir, toolchainsDir, cliCacheDir] = yield* Effect.all([
      assertSafeMountPath("userdata", spec.mounts.userdataDir),
      assertSafeMountPath("workspaces", spec.mounts.workspacesDir),
      assertSafeMountPath("toolchains", spec.mounts.toolchainsDir),
      assertSafeMountPath("cli-cache", spec.mounts.cliCacheDir),
    ]);

    const envEntries: Array<readonly [string, string]> = [
      ...REQUIRED_CONTAINER_ENV,
      ...resolveProxyEnv(hostEnv),
    ];
    if (spec.env) {
      for (const [key, value] of Object.entries(spec.env)) {
        const upperKey = key.toUpperCase();
        if (isDisallowedEnvKey(key)) continue;
        if (
          (upperKey === "HTTP_PROXY" || upperKey === "HTTPS_PROXY") &&
          !isHttpProxyUrl(value.trim())
        ) {
          continue;
        }
        envEntries.push([key, value]);
      }
    }

    const args: Array<string> = [
      "run",
      "-d",
      "--name",
      containerName,
      "--restart",
      "unless-stopped",
      "--label",
      `${SANDBOX_LABEL_KEY}=${sandboxId}`,
      "-p",
      `127.0.0.1:${spec.loopbackPort}:${SANDBOX_CONTAINER_PORT}`,
      "--mount",
      `type=bind,source=${userdataDir},target=${SANDBOX_CONTAINER_PATHS.userdata}`,
      "--mount",
      `type=bind,source=${workspacesDir},target=${SANDBOX_CONTAINER_PATHS.workspaces}`,
      "--mount",
      `type=bind,source=${toolchainsDir},target=${SANDBOX_CONTAINER_PATHS.toolchains}`,
      "--mount",
      `type=bind,source=${cliCacheDir},target=${SANDBOX_CONTAINER_PATHS.cliCache},readonly`,
    ];
    for (const [key, value] of envEntries) {
      args.push("-e", `${key}=${value}`);
    }
    args.push(image);
    if (spec.command) {
      args.push(...spec.command);
    }

    const result = yield* runDocker("create-container", args, { target: containerName });
    if (result.exitCode !== 0 || result.stdout.length === 0) {
      return yield* new DockerCliError({
        operation: "create-container",
        category: "command-failed",
        target: containerName,
        exitCode: result.exitCode,
      });
    }
    return {
      containerId: result.stdout.split(/\r?\n/u)[0]!.trim(),
      containerName,
      sandboxId,
    };
  });

  const stopContainer = Effect.fn("DockerCliAdapter.stopContainer")(function* (name: string) {
    const containerName = yield* validateIdentifier("stop-container", name, "containerName");
    const result = yield* runDocker("stop-container", ["stop", containerName], {
      target: containerName,
    });
    if (result.exitCode !== 0) {
      return yield* new DockerCliError({
        operation: "stop-container",
        category: "command-failed",
        target: containerName,
        exitCode: result.exitCode,
      });
    }
  });

  const restartContainer = Effect.fn("DockerCliAdapter.restartContainer")(function* (name: string) {
    const containerName = yield* validateIdentifier("restart-container", name, "containerName");
    const result = yield* runDocker("restart-container", ["restart", containerName], {
      target: containerName,
    });
    if (result.exitCode !== 0) {
      return yield* new DockerCliError({
        operation: "restart-container",
        category: "command-failed",
        target: containerName,
        exitCode: result.exitCode,
      });
    }
  });

  const removeContainer = Effect.fn("DockerCliAdapter.removeContainer")(function* (
    name: string,
    options?: { readonly force?: boolean },
  ) {
    const containerName = yield* validateIdentifier("remove-container", name, "containerName");
    const args = options?.force ? ["rm", "--force", containerName] : ["rm", containerName];
    const result = yield* runDocker("remove-container", args, { target: containerName });
    if (result.exitCode !== 0) {
      return yield* new DockerCliError({
        operation: "remove-container",
        category: "command-failed",
        target: containerName,
        exitCode: result.exitCode,
      });
    }
  });

  const inspectSandboxContainers = Effect.fn("DockerCliAdapter.inspectSandboxContainers")(
    function* () {
      const result = yield* runDocker("inspect-containers", [
        "ps",
        "-a",
        "--filter",
        `label=${SANDBOX_LABEL_KEY}`,
        "--format",
        "{{json .}}",
      ]);
      if (result.exitCode !== 0) {
        return yield* new DockerCliError({
          operation: "inspect-containers",
          category: "command-failed",
          exitCode: result.exitCode,
        });
      }
      if (result.stdout.length === 0) return [];
      const containers: Array<InspectedSandboxContainer> = [];
      for (const line of result.stdout.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        const decoded = decodeDockerPsRow(trimmed);
        if (Option.isNone(decoded)) {
          return yield* new DockerCliError({
            operation: "inspect-containers",
            category: "parse-failed",
          });
        }
        const row = decoded.value;
        const sandboxId = extractSandboxLabel(row.Labels);
        if (!sandboxId) continue;
        containers.push({
          containerId: row.ID,
          containerName: row.Names,
          sandboxId,
          image: row.Image,
          state: row.State,
          status: row.Status,
          ports: row.Ports,
        });
      }
      return containers;
    },
  );

  return DockerCliAdapter.of({
    checkHealth,
    ensureImage,
    createAndStartContainer,
    stopContainer,
    restartContainer,
    removeContainer,
    inspectSandboxContainers,
  });
});

export const layer = Layer.effect(DockerCliAdapter, make);
