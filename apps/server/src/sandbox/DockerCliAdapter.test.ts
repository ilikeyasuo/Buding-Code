import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DockerCliAdapter from "./DockerCliAdapter.ts";

interface CapturedCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

function makeHandle(input: {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}) {
  const exitCode = Effect.succeed(ChildProcessSpawner.ExitCode(input.exitCode ?? 0));
  const stdout = input.stdout ? Stream.make(new TextEncoder().encode(input.stdout)) : Stream.empty;
  const stderr = input.stderr ? Stream.make(new TextEncoder().encode(input.stderr)) : Stream.empty;
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(4242),
    exitCode,
    exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout,
    stderr,
    all: Stream.concat(stdout, stderr),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

const extractCommand = (command: ChildProcess.Command): CapturedCommand => {
  if (command._tag === "StandardCommand") {
    return {
      command: command.command,
      args: command.args.map((arg) => (Redacted.isRedacted(arg) ? Redacted.value(arg) : arg)),
    };
  }
  throw new Error(`Unexpected command tag: ${command._tag}`);
};

const makeAdapter = (input: {
  readonly onCommand: (
    cmd: CapturedCommand,
  ) => ReturnType<typeof makeHandle> | Effect.Effect<never, PlatformError.PlatformError>;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
}) => {
  const commands: Array<CapturedCommand> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    const captured = extractCommand(command);
    commands.push(captured);
    const result = input.onCommand(captured);
    return Effect.isEffect(result) ? result : Effect.succeed(result);
  });
  return Effect.gen(function* () {
    const context = yield* Layer.build(
      DockerCliAdapter.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        ),
      ),
    );
    const adapter = yield* Effect.service(DockerCliAdapter.DockerCliAdapter).pipe(
      Effect.provide(context),
    );
    return { adapter, commands };
  }).pipe(
    Effect.provideService(HostProcess.Environment, input.env ?? {}),
    Effect.provideService(HostProcess.HomeDirectory, input.homeDir ?? "/Users/tester"),
    Effect.provide(NodeServices.layer),
  );
};

const baseMounts = {
  userdataDir: "/Users/tester/.t3/userdata/sandboxes/sb-1/userdata",
  workspacesDir: "/Users/tester/.t3/userdata/sandboxes/sb-1/workspaces",
  toolchainsDir: "/Users/tester/.t3/userdata/sandboxes/sb-1/toolchains",
  cliCacheDir: "/Users/tester/.t3/userdata/sandboxes/cli-cache",
} as const;

describe("DockerCliAdapter", () => {
  it.effect(
    "builds secure docker run arguments with loopback binding, exact mounts, required env, and HTTP(S) proxies only",
    () =>
      Effect.gen(function* () {
        const { adapter, commands } = yield* makeAdapter({
          env: {
            HTTP_PROXY: "http://127.0.0.1:7890",
            HTTPS_PROXY: "https://proxy.example.com:8443",
            ALL_PROXY: "socks5://127.0.0.1:1080",
            all_proxy: "socks5h://127.0.0.1:1081",
            SOCKS_PROXY: "socks5://127.0.0.1:1082",
          },
          onCommand: () => makeHandle({ stdout: "abc123def456\n" }),
        });

        const created = yield* adapter.createAndStartContainer({
          sandboxId: "sb-1",
          containerName: "bud-sandbox-sb-1",
          loopbackPort: 43123,
          mounts: baseMounts,
        });

        expect(created).toEqual({
          containerId: "abc123def456",
          containerName: "bud-sandbox-sb-1",
          sandboxId: "sb-1",
        });
        expect(commands).toHaveLength(1);
        const { command, args } = commands[0]!;
        expect(command).toBe("docker");
        expect(args.slice(0, 2)).toEqual(["run", "-d"]);

        expect(args).toContain("--name");
        expect(args[args.indexOf("--name") + 1]).toBe("bud-sandbox-sb-1");

        expect(args).toContain("--restart");
        expect(args[args.indexOf("--restart") + 1]).toBe("unless-stopped");

        expect(args).toContain("--label");
        expect(args[args.indexOf("--label") + 1]).toBe("bud.sandbox.id=sb-1");

        expect(args).toContain("-p");
        expect(args[args.indexOf("-p") + 1]).toBe("127.0.0.1:43123:3773");

        const mounts = args.flatMap((arg, index) => (arg === "--mount" ? [args[index + 1]!] : []));
        expect(mounts).toEqual([
          `type=bind,source=${baseMounts.userdataDir},target=/var/lib/bud-sandbox/userdata`,
          `type=bind,source=${baseMounts.workspacesDir},target=/workspaces`,
          `type=bind,source=${baseMounts.toolchainsDir},target=/var/lib/bud-sandbox/toolchains`,
          `type=bind,source=${baseMounts.cliCacheDir},target=/opt/bud-cli,readonly`,
        ]);

        const envArgs = args.flatMap((arg, index) => (arg === "-e" ? [args[index + 1]!] : []));
        expect(envArgs).toContain("SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt");
        expect(envArgs).toContain("AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1");
        expect(envArgs).toContain("AGY_ACP_FORCE_FILE_STORAGE=1");
        expect(envArgs).toContain("AGY_CLI_DISABLE_AUTO_UPDATE=true");
        expect(envArgs).toContain("SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0");
        expect(envArgs).toContain("HOME=/var/lib/bud-sandbox/userdata/home");
        expect(envArgs).toContain("T3CODE_HOME=/var/lib/bud-sandbox");
        expect(envArgs).toContain("T3CODE_HOST=0.0.0.0");
        expect(envArgs).toContain("T3CODE_PORT=3773");
        expect(envArgs).toContain("T3CODE_NO_BROWSER=1");
        expect(envArgs).toContain("MISE_DATA_DIR=/var/lib/bud-sandbox/toolchains");
        expect(envArgs).toContain("T3_SANDBOX_WORKSPACES_ROOT=/workspaces");
        expect(envArgs).toContain("HTTP_PROXY=http://127.0.0.1:7890");
        expect(envArgs).toContain("HTTPS_PROXY=https://proxy.example.com:8443");
        expect(envArgs.some((entry) => /socks|all_proxy/iu.test(entry))).toBe(false);
      }),
  );

  it.effect(
    "drops SOCKS proxies case-insensitively and does not let empty HTTP_PROXY mask http_proxy",
    () =>
      Effect.gen(function* () {
        const { adapter, commands } = yield* makeAdapter({
          env: {
            HTTP_PROXY: "",
            http_proxy: "http://127.0.0.1:7890",
            HTTPS_PROXY: "socks5h://127.0.0.1:1081",
          },
          onCommand: () => makeHandle({ stdout: "container-id\n" }),
        });

        yield* adapter.createAndStartContainer({
          sandboxId: "sb-2",
          containerName: "bud-sandbox-sb-2",
          loopbackPort: 43124,
          mounts: baseMounts,
          env: {
            http_proxy: "socks5://127.0.0.1:1080",
            https_proxy: "socks5h://127.0.0.1:1082",
          },
        });

        const envArgs = commands[0]!.args.flatMap((arg, index, all) =>
          arg === "-e" ? [all[index + 1]!] : [],
        );
        expect(envArgs).toContain("HTTP_PROXY=http://127.0.0.1:7890");
        expect(envArgs.some((entry) => entry.startsWith("HTTPS_PROXY="))).toBe(false);
        expect(envArgs.some((entry) => entry.startsWith("http_proxy="))).toBe(false);
        expect(envArgs.some((entry) => entry.startsWith("https_proxy="))).toBe(false);
        expect(envArgs.some((entry) => /socks|all_proxy/iu.test(entry))).toBe(false);
      }),
  );

  it.effect.each([
    { label: "~/.ssh", workspacesDir: "/Users/tester/.ssh" },
    { label: "~/.ssh subdirectory", workspacesDir: "/Users/tester/.ssh/keys" },
    { label: "~/.gitconfig", workspacesDir: "/Users/tester/.gitconfig" },
    { label: "~/.gemini", workspacesDir: "/Users/tester/.gemini" },
    { label: "~/.gemini subdirectory", workspacesDir: "/Users/tester/.gemini/antigravity" },
    { label: "~/.t3/userdata root", userdataDir: "/Users/tester/.t3/userdata" },
    { label: "~/.t3/userdata/sandboxes root", userdataDir: "/Users/tester/.t3/userdata/sandboxes" },
    { label: "~/.t3/userdata/secrets", userdataDir: "/Users/tester/.t3/userdata/secrets" },
    { label: "~/.bud/userdata root", userdataDir: "/Users/tester/.bud/userdata" },
    { label: "home directory ancestor", workspacesDir: "/Users/tester" },
    { label: "traversal into ~/.ssh", workspacesDir: "/Users/tester/projects/../.ssh" },
  ])("rejects forbidden host mount: $label", (override) =>
    Effect.gen(function* () {
      const { adapter, commands } = yield* makeAdapter({
        homeDir: "/Users/tester",
        onCommand: () => makeHandle({ stdout: "should-not-run\n" }),
      });

      const exit = yield* adapter
        .createAndStartContainer({
          sandboxId: "sb-bad",
          containerName: "bud-sandbox-sb-bad",
          loopbackPort: 43125,
          mounts: { ...baseMounts, ...override },
        })
        .pipe(Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      expect(commands).toHaveLength(0);
    }),
  );

  it.effect("rejects non-existent leaf path beneath a symlinked parent targeting ~/.ssh", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-docker-symlink-check-" }),
      );
      const fakeHome = path.join(tempRoot, "home");
      const fakeSsh = path.join(fakeHome, ".ssh");
      const symlinkToSsh = path.join(tempRoot, "alias-ssh");
      yield* fs.makeDirectory(fakeSsh, { recursive: true });
      yield* fs.symlink(fakeSsh, symlinkToSsh);

      const { adapter, commands } = yield* makeAdapter({
        homeDir: fakeHome,
        onCommand: () => makeHandle({ stdout: "should-not-run\n" }),
      });
      const safeRoot = path.join(tempRoot, "safe");
      const exit = yield* adapter
        .createAndStartContainer({
          sandboxId: "sb-symlink",
          containerName: "bud-sandbox-sb-symlink",
          loopbackPort: 43126,
          mounts: {
            userdataDir: path.join(safeRoot, "userdata"),
            workspacesDir: path.join(symlinkToSsh, "does-not-exist-yet"),
            toolchainsDir: path.join(safeRoot, "toolchains"),
            cliCacheDir: path.join(safeRoot, "cli-cache"),
          },
        })
        .pipe(Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      expect(commands).toHaveLength(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects dangling symlink targeting ~/.ssh and symlink loops", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-docker-dangling-symlink-" }),
      );
      const fakeHome = path.join(tempRoot, "home");
      const fakeSsh = path.join(fakeHome, ".ssh");
      const danglingToSsh = path.join(tempRoot, "dangling-ssh");
      const loopA = path.join(tempRoot, "loop-a");
      const loopB = path.join(tempRoot, "loop-b");
      yield* fs.makeDirectory(fakeSsh, { recursive: true });
      yield* fs.symlink(path.join(fakeSsh, "new-dir"), danglingToSsh);
      yield* fs.symlink(loopB, loopA);
      yield* fs.symlink(loopA, loopB);

      const { adapter, commands } = yield* makeAdapter({
        homeDir: fakeHome,
        onCommand: () => makeHandle({ stdout: "should-not-run\n" }),
      });
      const safeRoot = path.join(tempRoot, "safe");

      const danglingExit = yield* adapter
        .createAndStartContainer({
          sandboxId: "sb-dangling",
          containerName: "bud-sandbox-sb-dangling",
          loopbackPort: 43127,
          mounts: {
            userdataDir: path.join(safeRoot, "userdata"),
            workspacesDir: danglingToSsh,
            toolchainsDir: path.join(safeRoot, "toolchains"),
            cliCacheDir: path.join(safeRoot, "cli-cache"),
          },
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(danglingExit)).toBe(true);

      const loopExit = yield* adapter
        .createAndStartContainer({
          sandboxId: "sb-loop",
          containerName: "bud-sandbox-sb-loop",
          loopbackPort: 43128,
          mounts: {
            userdataDir: path.join(safeRoot, "userdata"),
            workspacesDir: loopA,
            toolchainsDir: path.join(safeRoot, "toolchains"),
            cliCacheDir: path.join(safeRoot, "cli-cache"),
          },
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(loopExit)).toBe(true);
      expect(commands).toHaveLength(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects invalid loopback ports", () =>
    Effect.gen(function* () {
      const { adapter, commands } = yield* makeAdapter({
        onCommand: () => makeHandle({ stdout: "should-not-run\n" }),
      });

      const exit = yield* adapter
        .createAndStartContainer({
          sandboxId: "sb-port",
          containerName: "bud-sandbox-sb-port",
          loopbackPort: 0,
          mounts: baseMounts,
        })
        .pipe(Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      expect(commands).toHaveLength(0);
    }),
  );

  it.effect("reports health status and handles missing docker binary", () =>
    Effect.gen(function* () {
      const ok = yield* makeAdapter({
        onCommand: () => makeHandle({ stdout: "27.4.1\n" }),
      });
      expect(yield* ok.adapter.checkHealth()).toEqual({
        available: true,
        serverVersion: "27.4.1",
      });

      const missing = yield* makeAdapter({
        onCommand: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
              pathOrDescriptor: "docker",
            }),
          ),
      });
      expect(yield* missing.adapter.checkHealth()).toEqual({
        available: false,
        reason: "missing-binary",
      });
    }),
  );

  it.effect("checks image existence and builds only when missing", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const existing = yield* makeAdapter({
        onCommand: () => makeHandle({ exitCode: 0 }),
      });
      expect(yield* existing.adapter.ensureImage({ image: "bud-sandbox:test" })).toEqual({
        image: "bud-sandbox:test",
        built: false,
      });
      expect(existing.commands).toEqual([
        { command: "docker", args: ["image", "inspect", "bud-sandbox:test"] },
      ]);

      const contextDir = path.resolve(".");
      const dockerfilePath = path.join(contextDir, "infra", "sandbox", "Dockerfile");
      const missing = yield* makeAdapter({
        onCommand: (cmd) =>
          cmd.args[0] === "image"
            ? makeHandle({ exitCode: 1, stderr: "No such image" })
            : makeHandle({ exitCode: 0 }),
      });
      expect(
        yield* missing.adapter.ensureImage({
          image: "bud-sandbox:test",
          contextDir,
          dockerfilePath: "infra/sandbox/Dockerfile",
        }),
      ).toEqual({ image: "bud-sandbox:test", built: true });
      expect(missing.commands).toEqual([
        { command: "docker", args: ["image", "inspect", "bud-sandbox:test"] },
        {
          command: "docker",
          args: ["build", "-t", "bud-sandbox:test", "-f", dockerfilePath, contextDir],
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("supports stop, restart, remove, and label-filtered inspect", () =>
    Effect.gen(function* () {
      const row = JSON.stringify({
        ID: "a1b2c3d4",
        Names: "bud-sandbox-sb-1",
        Image: "bud-sandbox:node22-bookworm-slim",
        State: "running",
        Status: "Up 2 minutes",
        Ports: "127.0.0.1:43123->3773/tcp",
        Labels: "com.example=1,bud.sandbox.id=sb-1",
      });
      const { adapter, commands } = yield* makeAdapter({
        onCommand: (cmd) =>
          cmd.args[0] === "ps" ? makeHandle({ stdout: `${row}\n` }) : makeHandle({ exitCode: 0 }),
      });

      yield* adapter.stopContainer("bud-sandbox-sb-1");
      yield* adapter.restartContainer("bud-sandbox-sb-1");
      yield* adapter.removeContainer("bud-sandbox-sb-1", { force: true });
      const containers = yield* adapter.inspectSandboxContainers();

      expect(containers).toEqual([
        {
          containerId: "a1b2c3d4",
          containerName: "bud-sandbox-sb-1",
          sandboxId: "sb-1",
          image: "bud-sandbox:node22-bookworm-slim",
          state: "running",
          status: "Up 2 minutes",
          ports: "127.0.0.1:43123->3773/tcp",
        },
      ]);
      expect(commands).toEqual([
        { command: "docker", args: ["stop", "bud-sandbox-sb-1"] },
        { command: "docker", args: ["restart", "bud-sandbox-sb-1"] },
        { command: "docker", args: ["rm", "--force", "bud-sandbox-sb-1"] },
        {
          command: "docker",
          args: ["ps", "-a", "--filter", "label=bud.sandbox.id", "--format", "{{json .}}"],
        },
      ]);
    }),
  );
});
