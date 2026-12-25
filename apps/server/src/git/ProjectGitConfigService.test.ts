import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectGitConfigService from "./ProjectGitConfigService.ts";

const makeTestLayer = (cwd: string) =>
  ProjectGitConfigService.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(cwd, { prefix: "t3-project-git-config-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const runCommand = (
  cmd: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly stdin?: string;
  },
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(cmd, [...args], {
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        ...(options?.env ? { env: options.env } : {}),
        ...(options?.stdin !== undefined
          ? { stdin: Stream.make(new TextEncoder().encode(options.stdin)) }
          : {}),
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return { stdout, stderr, exitCode: Number(exitCode) };
  }).pipe(Effect.scoped);

const initRepo = (cwd: string) =>
  Effect.gen(function* () {
    const res = yield* runCommand("git", ["init", "-b", "main"], { cwd });
    assert.strictEqual(res.exitCode, 0, res.stderr);
  });

const readMode = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(filePath);
    return info.mode & 0o777;
  });

const swapEnvVar = (key: string, next: string | undefined): string | undefined => {
  const previous = process.env[key];
  if (next === undefined) delete process.env[key];
  else process.env[key] = next;
  return previous;
};

const swapHomeEnv = (next: string | undefined): string | undefined => swapEnvVar("HOME", next);

const parseFirstQuotedCommand = (value: string): string => {
  const trimmed = value.startsWith("!") ? value.slice(1).trim() : value.trim();
  const match = /^'((?:[^']|'\\'')*)'/.exec(trimmed);
  if (match?.[1] !== undefined) {
    return match[1].replaceAll("'\\''", "'");
  }
  return trimmed;
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ProjectGitConfigService", (it) => {
  it.effect(
    "writes and clears user.name and user.email strictly in repo .git/config without touching global gitconfig",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-repo-" }),
        );
        const homeDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-home-" }),
        );
        const globalGitConfig = path.join(homeDir, ".gitconfig");
        const globalContent = "[user]\n\tname = Global User\n\temail = global@example.com\n";
        yield* fs.writeFileString(globalGitConfig, globalContent);
        const previousHome = swapHomeEnv(homeDir);
        yield* Effect.addFinalizer(() => Effect.sync(() => void swapHomeEnv(previousHome)));

        yield* initRepo(repoDir);
        const service = yield* ProjectGitConfigService.ProjectGitConfigService;
        const projectId = ProjectId.make("project-identity");

        // Local config is initially empty even though global .gitconfig sets user.name/email.
        assert.deepStrictEqual(yield* service.getConfig(repoDir), {
          userName: null,
          userEmail: null,
          credentialKind: "none",
          hasStoredCredential: false,
        });

        const updated = yield* service.setConfig(projectId, repoDir, {
          userName: "Sandbox Bot",
          userEmail: "bot@example.com",
        });
        assert.deepStrictEqual(updated, {
          userName: "Sandbox Bot",
          userEmail: "bot@example.com",
          credentialKind: "none",
          hasStoredCredential: false,
        });

        const localConfig = yield* fs.readFileString(path.join(repoDir, ".git", "config"));
        assert.isTrue(localConfig.includes("name = Sandbox Bot"));
        assert.isTrue(localConfig.includes("email = bot@example.com"));
        assert.strictEqual(yield* fs.readFileString(globalGitConfig), globalContent);

        const cleared = yield* service.setConfig(projectId, repoDir, {
          userName: null,
          userEmail: null,
        });
        assert.deepStrictEqual(cleared, {
          userName: null,
          userEmail: null,
          credentialKind: "none",
          hasStoredCredential: false,
        });
        assert.strictEqual(yield* fs.readFileString(globalGitConfig), globalContent);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ProjectGitConfigService.layer.pipe(
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-git-cfg-" }),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "stores HTTPS token with 0600 permissions, configures local credential.helper, masks getConfig, and clears cleanly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-https-" }),
        );
        yield* initRepo(repoDir);
        const serverConfig = yield* ServerConfig.ServerConfig;
        const service = yield* ProjectGitConfigService.ProjectGitConfigService;
        const projectId = ProjectId.make("project-https");
        const secretToken = "ghp_superSecretTokenValue_123456";

        const status = yield* service.setConfig(projectId, repoDir, {
          userName: "Alice",
          credential: {
            kind: "https-token",
            username: "alice-bot",
            token: secretToken,
          },
        });
        assert.deepStrictEqual(status, {
          userName: "Alice",
          userEmail: null,
          credentialKind: "https-token",
          hasStoredCredential: true,
        });
        assert.isFalse(JSON.stringify(status).includes(secretToken));

        const readBack = yield* service.getConfig(repoDir);
        assert.deepStrictEqual(readBack, status);
        assert.isFalse(JSON.stringify(readBack).includes(secretToken));

        const localConfig = yield* fs.readFileString(path.join(repoDir, ".git", "config"));
        assert.isFalse(localConfig.includes(secretToken));
        assert.isTrue(localConfig.includes("helper ="));

        const credsDir = path.join(serverConfig.stateDir, "project-git-creds", projectId);
        const tokenFile = path.join(credsDir, "https-token");
        const usernameFile = path.join(credsDir, "https-username");
        const helperScript = path.join(credsDir, "https-helper.sh");
        assert.strictEqual(yield* readMode(tokenFile), 0o600);
        assert.strictEqual(yield* readMode(usernameFile), 0o600);
        assert.strictEqual(yield* readMode(helperScript), 0o700);
        assert.isFalse((yield* fs.readFileString(helperScript)).includes(secretToken));

        const helperGet = yield* runCommand("/bin/sh", [helperScript, "get"], {
          stdin: "protocol=https\nhost=github.com\n\n",
        });
        assert.strictEqual(helperGet.exitCode, 0, helperGet.stderr);
        assert.isTrue(helperGet.stdout.includes("username=alice-bot\n"));
        assert.isTrue(helperGet.stdout.includes(`password=${secretToken}\n`));

        // Plain HTTP must never receive the stored token.
        const helperHttp = yield* runCommand("/bin/sh", [helperScript, "get"], {
          stdin: "protocol=http\nhost=example.com\n\n",
        });
        assert.strictEqual(helperHttp.exitCode, 0);
        assert.strictEqual(helperHttp.stdout, "");

        // Clearing removes stored credentials and unsets local credential.helper.
        const cleared = yield* service.setConfig(projectId, repoDir, { credential: null });
        assert.deepStrictEqual(cleared, {
          userName: "Alice",
          userEmail: null,
          credentialKind: "none",
          hasStoredCredential: false,
        });
        assert.isFalse(yield* fs.exists(tokenFile));
        assert.isFalse(yield* fs.exists(helperScript));
        const helperCheck = yield* runCommand(
          "git",
          ["config", "--local", "--get-all", "credential.helper"],
          { cwd: repoDir },
        );
        assert.strictEqual(helperCheck.exitCode, 1);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer(process.cwd()))),
  );

  it.effect(
    "stores SSH key and passphrase with 0600 permissions, switches from HTTPS cleanly, and clears core.sshCommand",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-ssh-" }),
        );
        yield* initRepo(repoDir);
        const serverConfig = yield* ServerConfig.ServerConfig;
        const service = yield* ProjectGitConfigService.ProjectGitConfigService;
        const projectId = ProjectId.make("project-ssh");
        const fakeKey =
          "-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET_KEY_BODY\n-----END OPENSSH PRIVATE KEY-----";
        const fakePassphrase = "super-secret-passphrase";

        // Seed HTTPS first to verify switching removes old credential helper and secret files.
        yield* service.setConfig(projectId, repoDir, {
          credential: { kind: "https-token", token: "old-token" },
        });
        const status = yield* service.setConfig(projectId, repoDir, {
          credential: { kind: "ssh-key", privateKey: fakeKey, passphrase: fakePassphrase },
        });
        assert.deepStrictEqual(status, {
          userName: null,
          userEmail: null,
          credentialKind: "ssh-key",
          hasStoredCredential: true,
        });
        assert.isFalse(JSON.stringify(status).includes("SECRET_KEY_BODY"));
        assert.isFalse(JSON.stringify(status).includes(fakePassphrase));

        const readBack = yield* service.getConfig(repoDir);
        assert.deepStrictEqual(readBack, status);

        const credsDir = path.join(serverConfig.stateDir, "project-git-creds", projectId);
        assert.isFalse(yield* fs.exists(path.join(credsDir, "https-token")));
        assert.strictEqual(yield* readMode(path.join(credsDir, "id_key")), 0o600);
        assert.strictEqual(yield* readMode(path.join(credsDir, "ssh-passphrase")), 0o600);
        assert.strictEqual(yield* readMode(path.join(credsDir, "ssh-askpass.sh")), 0o700);
        assert.strictEqual(yield* readMode(path.join(credsDir, "ssh-wrapper.sh")), 0o700);

        const localConfig = yield* fs.readFileString(path.join(repoDir, ".git", "config"));
        assert.isFalse(localConfig.includes("SECRET_KEY_BODY"));
        assert.isFalse(localConfig.includes(fakePassphrase));
        assert.isTrue(localConfig.includes("sshCommand ="));

        const helperCheck = yield* runCommand(
          "git",
          ["config", "--local", "--get-all", "credential.helper"],
          { cwd: repoDir },
        );
        assert.strictEqual(helperCheck.exitCode, 1);

        const wrapper = yield* runCommand(
          "git",
          ["config", "--local", "--get", "core.sshCommand"],
          { cwd: repoDir },
        );
        const wrapperPath = parseFirstQuotedCommand(wrapper.stdout.trim());
        const wrapperContent = yield* fs.readFileString(wrapperPath);
        assert.isTrue(wrapperContent.includes("UserKnownHostsFile="));
        assert.isTrue(wrapperContent.includes("IdentitiesOnly=yes"));

        const cleared = yield* service.setConfig(projectId, repoDir, { credential: null });
        assert.deepStrictEqual(cleared, {
          userName: null,
          userEmail: null,
          credentialKind: "none",
          hasStoredCredential: false,
        });
        assert.isFalse(yield* fs.exists(credsDir));
        const sshCheck = yield* runCommand(
          "git",
          ["config", "--local", "--get", "core.sshCommand"],
          { cwd: repoDir },
        );
        assert.strictEqual(sshCheck.exitCode, 1);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer(process.cwd()))),
  );

  it.effect(
    "withCloneGitEnv provides temporary GIT_ASKPASS and GIT_SSH_COMMAND without leaking secrets in env and cleans up",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ProjectGitConfigService.ProjectGitConfigService;
        const projectId = ProjectId.make("project-clone-env");
        const token = "glpat-temp-clone-secret";

        let askpassPath = "";
        yield* service.withCloneGitEnv(
          projectId,
          { kind: "https-token", username: "oauth2", token },
          (env) =>
            Effect.gen(function* () {
              assert.isDefined(env.GIT_ASKPASS);
              askpassPath = env.GIT_ASKPASS!;
              assert.isFalse(JSON.stringify(env).includes(token));
              assert.strictEqual(yield* readMode(askpassPath), 0o700);
              const userRes = yield* runCommand("/bin/sh", [
                askpassPath,
                "Username for 'https://gitlab.com': ",
              ]);
              const passRes = yield* runCommand("/bin/sh", [
                askpassPath,
                "Password for 'https://oauth2@gitlab.com': ",
              ]);
              assert.strictEqual(userRes.stdout.trim(), "oauth2");
              assert.strictEqual(passRes.stdout.trim(), token);

              const httpUser = yield* runCommand("/bin/sh", [
                askpassPath,
                "Username for 'http://example.com': ",
              ]);
              const httpPass = yield* runCommand("/bin/sh", [
                askpassPath,
                "Password for 'http://example.com': ",
              ]);
              const spoofedPass = yield* runCommand("/bin/sh", [
                askpassPath,
                "Password for 'http://evil.example/https://gitlab.com': ",
              ]);
              const nonUrlPass = yield* runCommand("/bin/sh", [askpassPath, "Password: "]);
              assert.strictEqual(httpUser.stdout, "");
              assert.notStrictEqual(httpUser.exitCode, 0);
              assert.strictEqual(httpPass.stdout, "");
              assert.notStrictEqual(httpPass.exitCode, 0);
              assert.strictEqual(spoofedPass.stdout, "");
              assert.notStrictEqual(spoofedPass.exitCode, 0);
              assert.strictEqual(nonUrlPass.stdout, "");
              assert.notStrictEqual(nonUrlPass.exitCode, 0);
            }),
        );
        assert.isFalse(yield* fs.exists(askpassPath));

        const fakeKey =
          "-----BEGIN OPENSSH PRIVATE KEY-----\nTEMP_KEY\n-----END OPENSSH PRIVATE KEY-----";
        let sshWrapperPath = "";
        const exit = yield* Effect.exit(
          service.withCloneGitEnv(projectId, { kind: "ssh-key", privateKey: fakeKey }, (env) =>
            Effect.gen(function* () {
              assert.isDefined(env.GIT_SSH_COMMAND);
              assert.isFalse(JSON.stringify(env).includes("TEMP_KEY"));
              sshWrapperPath = parseFirstQuotedCommand(env.GIT_SSH_COMMAND!);
              assert.isTrue(yield* fs.exists(sshWrapperPath));
              return yield* Effect.fail("boom" as const);
            }),
          ),
        );
        assert.isTrue(Exit.isFailure(exit));
        assert.isFalse(yield* fs.exists(sshWrapperPath));
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer(process.cwd()))),
  );

  it.effect("ignores inherited GIT_DIR when reading and writing local config", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-target-" }),
      );
      const otherRepoDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-other-" }),
      );
      yield* initRepo(repoDir);
      yield* initRepo(otherRepoDir);

      const previousGitDir = swapEnvVar("GIT_DIR", path.join(otherRepoDir, ".git"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => void swapEnvVar("GIT_DIR", previousGitDir)),
      );

      const service = yield* ProjectGitConfigService.ProjectGitConfigService;
      const projectId = ProjectId.make("project-git-dir-isolated");
      const updated = yield* service.setConfig(projectId, repoDir, {
        userName: "Target Repo Bot",
        userEmail: "target@example.com",
      });
      assert.deepStrictEqual(updated, {
        userName: "Target Repo Bot",
        userEmail: "target@example.com",
        credentialKind: "none",
        hasStoredCredential: false,
      });
      assert.deepStrictEqual(yield* service.getConfig(otherRepoDir), {
        userName: null,
        userEmail: null,
        credentialKind: "none",
        hasStoredCredential: false,
      });
    }).pipe(Effect.scoped, Effect.provide(makeTestLayer(process.cwd()))),
  );

  it.effect("rejects path traversal in projectId", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const repoDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-traversal-" }),
      );
      yield* initRepo(repoDir);
      const service = yield* ProjectGitConfigService.ProjectGitConfigService;
      const exit = yield* Effect.exit(
        service.setConfig(ProjectId.make("../escape"), repoDir, {
          credential: { kind: "https-token", token: "nope" },
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.scoped, Effect.provide(makeTestLayer(process.cwd()))),
  );
});
