import { TrimmedNonEmptyString, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  GitCommandError,
  type ProjectGitConfigInput,
  type ProjectGitConfigStatus,
  type ProjectGitCredentialInput,
} from "@t3tools/contracts/git";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "../config.ts";
import { unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";

const CREDS_DIR_NAME = "project-git-creds";
const HTTPS_TOKEN_FILE = "https-token";
const HTTPS_USERNAME_FILE = "https-username";
const HTTPS_HELPER_SCRIPT = "https-helper.sh";
const HTTPS_ASKPASS_SCRIPT = "https-askpass.sh";
const SSH_KEY_FILE = "id_key";
const SSH_PASSPHRASE_FILE = "ssh-passphrase";
const SSH_ASKPASS_SCRIPT = "ssh-askpass.sh";
const SSH_WRAPPER_SCRIPT = "ssh-wrapper.sh";
const DEFAULT_HTTPS_USERNAME = "x-access-token";

const isTrimmedNonEmpty = Schema.is(TrimmedNonEmptyString);

function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function parseFirstQuotedCommand(raw: string): string | null {
  const trimmed = raw.startsWith("!") ? raw.slice(1).trim() : raw.trim();
  if (trimmed.length === 0) return null;
  const match = /^'((?:[^']|'\\'')*)'/.exec(trimmed);
  if (match?.[1] !== undefined) {
    return match[1].replaceAll("'\\''", "'");
  }
  const firstToken = trimmed.split(/\s+/, 1)[0];
  return firstToken && firstToken.length > 0 ? firstToken : null;
}

function containsControlLineBreak(value: string): boolean {
  return value.includes("\0") || value.includes("\r") || value.includes("\n");
}

function buildHttpsHelperScript(): string {
  return `#!/bin/sh
[ "$1" = "get" ] || exit 0
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
proto=""
while IFS='=' read -r k v; do
  case "$k" in
    protocol) proto="$v" ;;
    "") break ;;
  esac
done
[ "$proto" = "https" ] || exit 0
if [ -f "$DIR/${HTTPS_USERNAME_FILE}" ]; then
  printf 'username='
  cat "$DIR/${HTTPS_USERNAME_FILE}"
else
  printf 'username=${DEFAULT_HTTPS_USERNAME}\\n'
fi
printf 'password='
cat "$DIR/${HTTPS_TOKEN_FILE}"
`;
}

function buildHttpsAskpassScript(): string {
  return `#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$1" in
  *"'https://"*|https://*) ;;
  *) exit 1 ;;
esac
case "$1" in
  *Username*|*username*)
    if [ -f "$DIR/${HTTPS_USERNAME_FILE}" ]; then
      cat "$DIR/${HTTPS_USERNAME_FILE}"
    else
      printf '%s\\n' '${DEFAULT_HTTPS_USERNAME}'
    fi
    ;;
  *Password*|*password*)
    cat "$DIR/${HTTPS_TOKEN_FILE}"
    ;;
  *)
    exit 1
    ;;
esac
`;
}

function buildSshAskpassScript(): string {
  return `#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec cat "$DIR/${SSH_PASSPHRASE_FILE}"
`;
}

function buildSshWrapperScript(withPassphrase: boolean): string {
  const passphraseEnv = withPassphrase
    ? `export SSH_ASKPASS="$DIR/${SSH_ASKPASS_SCRIPT}"
export SSH_ASKPASS_REQUIRE=force
export DISPLAY="\${DISPLAY:-:0}"
exec ssh -i "$DIR/${SSH_KEY_FILE}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$DIR/known_hosts" "$@"
`
    : `exec ssh -i "$DIR/${SSH_KEY_FILE}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$DIR/known_hosts" -o BatchMode=yes "$@"
`;
  return `#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
${passphraseEnv}`;
}

export class ProjectGitConfigService extends Context.Service<
  ProjectGitConfigService,
  {
    readonly getConfig: (
      projectCwd: string,
    ) => Effect.Effect<ProjectGitConfigStatus, GitCommandError>;
    readonly setConfig: (
      projectId: ProjectId,
      projectCwd: string,
      input: ProjectGitConfigInput,
    ) => Effect.Effect<ProjectGitConfigStatus, GitCommandError>;
    readonly withCloneGitEnv: <A, E, R>(
      projectId: ProjectId,
      credential: ProjectGitCredentialInput | null | undefined,
      effect: (env: NodeJS.ProcessEnv) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | GitCommandError, R>;
  }
>()("t3/git/ProjectGitConfigService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const hostPlatform = yield* HostProcess.Platform;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const credsRoot = path.resolve(config.stateDir, CREDS_DIR_NAME);

  const isInsideDirectory = (parent: string, candidate: string): boolean => {
    const rel = path.relative(parent, candidate);
    return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
  };

  const gitConfigFailure = (
    operation: string,
    cwd: string,
    detail: string,
    options?: {
      readonly argumentCount?: number;
      readonly exitCode?: number;
      readonly stdoutLength?: number;
      readonly stderrLength?: number;
      readonly cause?: unknown;
    },
  ) =>
    new GitCommandError({
      operation,
      command: "git",
      cwd,
      detail,
      ...(options?.argumentCount === undefined ? {} : { argumentCount: options.argumentCount }),
      ...(options?.exitCode === undefined ? {} : { exitCode: options.exitCode }),
      ...(options?.stdoutLength === undefined ? {} : { stdoutLength: options.stdoutLength }),
      ...(options?.stderrLength === undefined ? {} : { stderrLength: options.stderrLength }),
      ...(options?.cause === undefined ? {} : { cause: options.cause }),
    });

  const runGit = Effect.fn("ProjectGitConfigService.runGit")(function* (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
  ) {
    const handle = yield* spawner
      .spawn(
        ChildProcess.make("git", [...args], {
          cwd,
          env: {
            ...process.env,
            ...unsetInheritedRepositoryEnv(process.env, hostPlatform),
            GIT_TERMINAL_PROMPT: "0",
          },
          stdout: "pipe",
          stderr: "pipe",
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          gitConfigFailure(operation, cwd, "Failed to invoke git.", {
            argumentCount: args.length,
            cause,
          }),
        ),
      );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError((cause) =>
        gitConfigFailure(operation, cwd, "Failed to read git output.", {
          argumentCount: args.length,
          cause,
        }),
      ),
    );
    return {
      stdout,
      stderr,
      exitCode: Number(exitCode),
    };
  }, Effect.scoped);

  const ensureGitRepo = Effect.fn("ProjectGitConfigService.ensureGitRepo")(function* (
    operation: string,
    projectCwd: string,
  ) {
    const resolvedCwd = path.resolve(projectCwd);
    const info = yield* fileSystem
      .stat(resolvedCwd)
      .pipe(
        Effect.mapError((cause) =>
          gitConfigFailure(operation, resolvedCwd, "Project directory does not exist.", { cause }),
        ),
      );
    if (info.type !== "Directory") {
      return yield* gitConfigFailure(operation, resolvedCwd, "Project path is not a directory.");
    }
    const result = yield* runGit(operation, resolvedCwd, ["rev-parse", "--git-dir"]);
    if (result.exitCode !== 0) {
      return yield* gitConfigFailure(
        operation,
        resolvedCwd,
        "Project path is not a Git repository.",
        {
          argumentCount: 2,
          exitCode: result.exitCode,
          stdoutLength: result.stdout.length,
          stderrLength: result.stderr.length,
        },
      );
    }
    return resolvedCwd;
  });

  const getLocalConfigValues = Effect.fn("ProjectGitConfigService.getLocalConfigValues")(function* (
    cwd: string,
    key: string,
  ) {
    const result = yield* runGit("ProjectGitConfigService.getLocalConfigValues", cwd, [
      "config",
      "--local",
      "--get-all",
      key,
    ]);
    // Exit code 1 means the key is unset in .git/config.
    if (result.exitCode === 1) return [] as ReadonlyArray<string>;
    if (result.exitCode !== 0) {
      return yield* gitConfigFailure(
        "ProjectGitConfigService.getLocalConfigValues",
        cwd,
        "Failed to read local Git configuration.",
        {
          argumentCount: 4,
          exitCode: result.exitCode,
          stdoutLength: result.stdout.length,
          stderrLength: result.stderr.length,
        },
      );
    }
    return result.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  });

  const setLocalConfigValue = Effect.fn("ProjectGitConfigService.setLocalConfigValue")(function* (
    cwd: string,
    key: string,
    value: string,
    mode: "replace" | "add" = "replace",
  ) {
    const args =
      mode === "add"
        ? ["config", "--local", "--add", key, value]
        : ["config", "--local", key, value];
    const result = yield* runGit("ProjectGitConfigService.setLocalConfigValue", cwd, args);
    if (result.exitCode !== 0) {
      return yield* gitConfigFailure(
        "ProjectGitConfigService.setLocalConfigValue",
        cwd,
        "Failed to write local Git configuration.",
        {
          argumentCount: args.length,
          exitCode: result.exitCode,
          stdoutLength: result.stdout.length,
          stderrLength: result.stderr.length,
        },
      );
    }
  });

  const unsetLocalConfigKey = Effect.fn("ProjectGitConfigService.unsetLocalConfigKey")(function* (
    cwd: string,
    key: string,
  ) {
    const args = ["config", "--local", "--unset-all", key];
    const result = yield* runGit("ProjectGitConfigService.unsetLocalConfigKey", cwd, args);
    // Exit code 5 means the key does not exist.
    if (result.exitCode === 0 || result.exitCode === 5) return;
    return yield* gitConfigFailure(
      "ProjectGitConfigService.unsetLocalConfigKey",
      cwd,
      "Failed to unset local Git configuration.",
      {
        argumentCount: args.length,
        exitCode: result.exitCode,
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      },
    );
  });

  const ensureDirectory = Effect.fn("ProjectGitConfigService.ensureDirectory")(function* (
    dirPath: string,
    cwdForError: string,
  ) {
    yield* fileSystem.makeDirectory(dirPath, { recursive: true }).pipe(
      Effect.andThen(fileSystem.chmod(dirPath, 0o700)),
      Effect.mapError((cause) =>
        gitConfigFailure(
          "ProjectGitConfigService.ensureDirectory",
          cwdForError,
          "Failed to prepare project credential directory.",
          { cause },
        ),
      ),
    );
  });

  const resolveProjectCredsDir = Effect.fn("ProjectGitConfigService.resolveProjectCredsDir")(
    function* (projectId: ProjectId, cwdForError: string) {
      if (
        projectId.length === 0 ||
        projectId === "." ||
        projectId === ".." ||
        /[\\/\0]/.test(projectId)
      ) {
        return yield* gitConfigFailure(
          "ProjectGitConfigService.resolveProjectCredsDir",
          cwdForError,
          "Invalid project identifier for Git credentials.",
        );
      }
      const candidate = path.resolve(credsRoot, projectId);
      if (path.dirname(candidate) !== credsRoot || !isInsideDirectory(credsRoot, candidate)) {
        return yield* gitConfigFailure(
          "ProjectGitConfigService.resolveProjectCredsDir",
          cwdForError,
          "Invalid project credential path.",
        );
      }
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        const [realRoot, realCandidate] = yield* Effect.all([
          fileSystem.realPath(credsRoot),
          fileSystem.realPath(candidate),
        ]).pipe(
          Effect.mapError((cause) =>
            gitConfigFailure(
              "ProjectGitConfigService.resolveProjectCredsDir",
              cwdForError,
              "Failed to validate project credential directory.",
              { cause },
            ),
          ),
        );
        if (!isInsideDirectory(realRoot, realCandidate)) {
          return yield* gitConfigFailure(
            "ProjectGitConfigService.resolveProjectCredsDir",
            cwdForError,
            "Project credential directory escaped state directory.",
          );
        }
      }
      return candidate;
    },
  );

  const writeRestrictedFile = Effect.fn("ProjectGitConfigService.writeRestrictedFile")(function* (
    filePath: string,
    content: string,
    mode: 0o600 | 0o700,
    cwdForError: string,
  ) {
    yield* fileSystem.writeFileString(filePath, content, { mode }).pipe(
      Effect.andThen(fileSystem.chmod(filePath, mode)),
      Effect.mapError((cause) =>
        gitConfigFailure(
          "ProjectGitConfigService.writeRestrictedFile",
          cwdForError,
          "Failed to write project credential file.",
          { cause },
        ),
      ),
    );
  });

  const removeIfExists = (targetPath: string) =>
    fileSystem.remove(targetPath, { recursive: true, force: true }).pipe(Effect.ignore);

  const writeCredentialFiles = Effect.fn("ProjectGitConfigService.writeCredentialFiles")(function* (
    targetDir: string,
    credential: ProjectGitCredentialInput,
    options: { readonly forCloneEnv: boolean; readonly cwdForError: string },
  ) {
    if (credential.kind === "https-token") {
      if (containsControlLineBreak(credential.token)) {
        return yield* gitConfigFailure(
          "ProjectGitConfigService.writeCredentialFiles",
          options.cwdForError,
          "HTTPS token contains invalid line break characters.",
        );
      }
      if (credential.username !== undefined && containsControlLineBreak(credential.username)) {
        return yield* gitConfigFailure(
          "ProjectGitConfigService.writeCredentialFiles",
          options.cwdForError,
          "HTTPS username contains invalid line break characters.",
        );
      }
      const tokenPath = path.join(targetDir, HTTPS_TOKEN_FILE);
      const usernamePath = path.join(targetDir, HTTPS_USERNAME_FILE);
      yield* writeRestrictedFile(tokenPath, `${credential.token}\n`, 0o600, options.cwdForError);
      if (credential.username !== undefined) {
        yield* writeRestrictedFile(
          usernamePath,
          `${credential.username}\n`,
          0o600,
          options.cwdForError,
        );
      } else {
        yield* removeIfExists(usernamePath);
      }
      if (options.forCloneEnv) {
        const askpassPath = path.join(targetDir, HTTPS_ASKPASS_SCRIPT);
        yield* writeRestrictedFile(
          askpassPath,
          buildHttpsAskpassScript(),
          0o700,
          options.cwdForError,
        );
        return { kind: "https-token" as const, scriptPath: askpassPath };
      }
      const helperPath = path.join(targetDir, HTTPS_HELPER_SCRIPT);
      yield* writeRestrictedFile(helperPath, buildHttpsHelperScript(), 0o700, options.cwdForError);
      return { kind: "https-token" as const, scriptPath: helperPath };
    }

    if (credential.privateKey.includes("\0")) {
      return yield* gitConfigFailure(
        "ProjectGitConfigService.writeCredentialFiles",
        options.cwdForError,
        "SSH private key contains invalid null bytes.",
      );
    }
    if (credential.passphrase !== undefined && containsControlLineBreak(credential.passphrase)) {
      return yield* gitConfigFailure(
        "ProjectGitConfigService.writeCredentialFiles",
        options.cwdForError,
        "SSH passphrase contains invalid line break characters.",
      );
    }
    const keyPath = path.join(targetDir, SSH_KEY_FILE);
    const normalizedKey = credential.privateKey.endsWith("\n")
      ? credential.privateKey
      : `${credential.privateKey}\n`;
    yield* writeRestrictedFile(keyPath, normalizedKey, 0o600, options.cwdForError);
    const passphrasePath = path.join(targetDir, SSH_PASSPHRASE_FILE);
    const askpassPath = path.join(targetDir, SSH_ASKPASS_SCRIPT);
    const hasPassphrase = credential.passphrase !== undefined && credential.passphrase.length > 0;
    if (hasPassphrase) {
      yield* writeRestrictedFile(
        passphrasePath,
        `${credential.passphrase}\n`,
        0o600,
        options.cwdForError,
      );
      yield* writeRestrictedFile(askpassPath, buildSshAskpassScript(), 0o700, options.cwdForError);
    } else {
      yield* removeIfExists(passphrasePath);
      yield* removeIfExists(askpassPath);
    }
    const wrapperPath = path.join(targetDir, SSH_WRAPPER_SCRIPT);
    yield* writeRestrictedFile(
      wrapperPath,
      buildSshWrapperScript(hasPassphrase),
      0o700,
      options.cwdForError,
    );
    return {
      kind: "ssh-key" as const,
      scriptPath: wrapperPath,
      askpassPath: hasPassphrase ? askpassPath : null,
    };
  });

  const isStoredScriptPath = Effect.fn("ProjectGitConfigService.isStoredScriptPath")(function* (
    scriptPath: string,
    expectedFileName: string,
    secretFileName: string,
  ) {
    if (path.basename(scriptPath) !== expectedFileName) return null;
    const resolvedScript = path.resolve(scriptPath);
    const root = yield* fileSystem.realPath(credsRoot).pipe(Effect.orElseSucceed(() => credsRoot));
    const scriptReal = yield* fileSystem
      .realPath(resolvedScript)
      .pipe(Effect.orElseSucceed(() => resolvedScript));
    if (!isInsideDirectory(root, scriptReal)) return null;
    const secretPath = path.join(path.dirname(scriptReal), secretFileName);
    const hasSecret = yield* fileSystem.exists(secretPath).pipe(Effect.orElseSucceed(() => false));
    return { hasStoredCredential: hasSecret };
  });

  const getConfig: ProjectGitConfigService["Service"]["getConfig"] = Effect.fn(
    "ProjectGitConfigService.getConfig",
  )(function* (projectCwd) {
    const cwd = yield* ensureGitRepo("ProjectGitConfigService.getConfig", projectCwd);
    const [names, emails, helpers, sshCommands] = yield* Effect.all([
      getLocalConfigValues(cwd, "user.name"),
      getLocalConfigValues(cwd, "user.email"),
      getLocalConfigValues(cwd, "credential.helper"),
      getLocalConfigValues(cwd, "core.sshCommand"),
    ]);

    const rawName = names.at(-1)?.trim() ?? "";
    const rawEmail = emails.at(-1)?.trim() ?? "";
    const userName = isTrimmedNonEmpty(rawName) ? rawName : null;
    const userEmail = isTrimmedNonEmpty(rawEmail) ? rawEmail : null;

    let credentialKind: ProjectGitConfigStatus["credentialKind"] = "none";
    let hasStoredCredential = false;

    for (let i = helpers.length - 1; i >= 0; i--) {
      const helperScript = parseFirstQuotedCommand(helpers[i]!);
      if (helperScript === null) continue;
      const match = yield* isStoredScriptPath(helperScript, HTTPS_HELPER_SCRIPT, HTTPS_TOKEN_FILE);
      if (match !== null) {
        credentialKind = "https-token";
        hasStoredCredential = match.hasStoredCredential;
        break;
      }
    }

    if (credentialKind === "none") {
      const sshScript = sshCommands.at(-1);
      const parsedSsh = sshScript === undefined ? null : parseFirstQuotedCommand(sshScript);
      if (parsedSsh !== null) {
        const match = yield* isStoredScriptPath(parsedSsh, SSH_WRAPPER_SCRIPT, SSH_KEY_FILE);
        if (match !== null) {
          credentialKind = "ssh-key";
          hasStoredCredential = match.hasStoredCredential;
        }
      }
    }

    return {
      userName,
      userEmail,
      credentialKind,
      hasStoredCredential,
    };
  });

  const setConfig: ProjectGitConfigService["Service"]["setConfig"] = Effect.fn(
    "ProjectGitConfigService.setConfig",
  )(function* (projectId, projectCwd, input) {
    const cwd = yield* ensureGitRepo("ProjectGitConfigService.setConfig", projectCwd);
    // Validate inputs and credential path before mutating .git/config or disk state.
    if (typeof input.userName === "string" && containsControlLineBreak(input.userName)) {
      return yield* gitConfigFailure(
        "ProjectGitConfigService.setConfig",
        cwd,
        "Git user.name contains invalid line break characters.",
      );
    }
    if (typeof input.userEmail === "string" && containsControlLineBreak(input.userEmail)) {
      return yield* gitConfigFailure(
        "ProjectGitConfigService.setConfig",
        cwd,
        "Git user.email contains invalid line break characters.",
      );
    }
    const credsDir =
      input.credential === undefined ? null : yield* resolveProjectCredsDir(projectId, cwd);

    if (input.userName !== undefined) {
      if (input.userName === null) {
        yield* unsetLocalConfigKey(cwd, "user.name");
      } else {
        yield* setLocalConfigValue(cwd, "user.name", input.userName);
      }
    }

    if (input.userEmail !== undefined) {
      if (input.userEmail === null) {
        yield* unsetLocalConfigKey(cwd, "user.email");
      } else {
        yield* setLocalConfigValue(cwd, "user.email", input.userEmail);
      }
    }

    if (input.credential !== undefined && credsDir !== null) {
      if (input.credential === null) {
        yield* unsetLocalConfigKey(cwd, "credential.helper");
        yield* unsetLocalConfigKey(cwd, "core.sshCommand");
        yield* removeIfExists(credsDir);
      } else {
        yield* ensureDirectory(credsRoot, cwd);
        yield* ensureDirectory(credsDir, cwd);
        const written = yield* writeCredentialFiles(credsDir, input.credential, {
          forCloneEnv: false,
          cwdForError: cwd,
        });
        if (written.kind === "https-token") {
          yield* unsetLocalConfigKey(cwd, "core.sshCommand");
          yield* Effect.all(
            [
              removeIfExists(path.join(credsDir, SSH_KEY_FILE)),
              removeIfExists(path.join(credsDir, SSH_PASSPHRASE_FILE)),
              removeIfExists(path.join(credsDir, SSH_ASKPASS_SCRIPT)),
              removeIfExists(path.join(credsDir, SSH_WRAPPER_SCRIPT)),
              removeIfExists(path.join(credsDir, "known_hosts")),
            ],
            { discard: true },
          );
          yield* unsetLocalConfigKey(cwd, "credential.helper");
          // Empty helper resets global/system credential helpers so only this repo's token applies.
          yield* setLocalConfigValue(cwd, "credential.helper", "", "add");
          yield* setLocalConfigValue(
            cwd,
            "credential.helper",
            `!${shQuote(written.scriptPath)}`,
            "add",
          );
        } else {
          yield* unsetLocalConfigKey(cwd, "credential.helper");
          yield* Effect.all(
            [
              removeIfExists(path.join(credsDir, HTTPS_TOKEN_FILE)),
              removeIfExists(path.join(credsDir, HTTPS_USERNAME_FILE)),
              removeIfExists(path.join(credsDir, HTTPS_HELPER_SCRIPT)),
              removeIfExists(path.join(credsDir, HTTPS_ASKPASS_SCRIPT)),
            ],
            { discard: true },
          );
          yield* setLocalConfigValue(cwd, "core.sshCommand", shQuote(written.scriptPath));
        }
      }
    }

    return yield* getConfig(cwd);
  });

  const prepareCloneGitEnv = Effect.fn("ProjectGitConfigService.prepareCloneGitEnv")(function* (
    projectId: ProjectId,
    credential: ProjectGitCredentialInput,
  ) {
    const credsDir = yield* resolveProjectCredsDir(projectId, config.cwd);
    const credsDirExisted = yield* fileSystem
      .exists(credsDir)
      .pipe(Effect.orElseSucceed(() => false));
    yield* ensureDirectory(credsRoot, config.cwd);
    yield* ensureDirectory(credsDir, config.cwd);
    const tempDir = yield* fileSystem
      .makeTempDirectory({ directory: credsDir, prefix: "tmp-" })
      .pipe(
        Effect.tap((dir) => fileSystem.chmod(dir, 0o700)),
        Effect.mapError((cause) =>
          gitConfigFailure(
            "ProjectGitConfigService.withCloneGitEnv",
            config.cwd,
            "Failed to create temporary credential directory.",
            { cause },
          ),
        ),
      );
    const written = yield* writeCredentialFiles(tempDir, credential, {
      forCloneEnv: true,
      cwdForError: config.cwd,
    }).pipe(
      Effect.tapError(() =>
        removeIfExists(tempDir).pipe(
          Effect.andThen(credsDirExisted ? Effect.void : removeIfExists(credsDir)),
        ),
      ),
    );
    const env: NodeJS.ProcessEnv =
      written.kind === "https-token"
        ? {
            GIT_ASKPASS: written.scriptPath,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "credential.helper",
            GIT_CONFIG_VALUE_0: "",
            GIT_TERMINAL_PROMPT: "0",
          }
        : {
            GIT_SSH_COMMAND: shQuote(written.scriptPath),
            GIT_TERMINAL_PROMPT: "0",
            SSH_ASKPASS: written.askpassPath ?? "",
            SSH_ASKPASS_REQUIRE: written.askpassPath ? "force" : "never",
          };
    return { credsDir, tempDir, env, credsDirExisted };
  });

  const withCloneGitEnv = <A, E, R>(
    projectId: ProjectId,
    credential: ProjectGitCredentialInput | null | undefined,
    effect: (env: NodeJS.ProcessEnv) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | GitCommandError, R> => {
    if (!credential) {
      return effect({});
    }
    return Effect.acquireUseRelease(
      prepareCloneGitEnv(projectId, credential),
      ({ env }) => effect(env),
      ({ credsDir, tempDir, credsDirExisted }) =>
        removeIfExists(tempDir).pipe(
          Effect.andThen(
            credsDirExisted
              ? Effect.void
              : fileSystem.readDirectory(credsDir).pipe(
                  Effect.flatMap((entries) =>
                    entries.length === 0 ? removeIfExists(credsDir) : Effect.void,
                  ),
                  Effect.ignore,
                ),
          ),
        ),
    );
  };

  return ProjectGitConfigService.of({
    getConfig,
    setConfig,
    withCloneGitEnv,
  });
});

export const layer = Layer.effect(ProjectGitConfigService, make);
