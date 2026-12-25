// oxlint-disable-next-line effecttsgo/node-builtin-import -- Used for CSPRNG admin tokens and UUID sandbox IDs.
import * as NodeCrypto from "node:crypto";

import {
  AuthCollaboratorClientScopes,
  AuthCollaboratorTerminalScopes,
  type AuthClientSession,
  type AuthSessionUpdateModelPolicyResult,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type SandboxCollaboratorGrantInput,
  type SandboxCollaboratorGrantResult,
  type SandboxCreateInput,
  type SandboxDeleteResult,
  type SandboxDockerHealth,
  SandboxError,
  SandboxId,
  type SandboxImportedMessage,
  type SandboxRecord,
  type SandboxRenameInput,
  type SandboxRevokeSessionInput,
  type SandboxRevokeSessionResult,
  type SandboxRevokeShareLinkInput,
  type SandboxRevokeShareLinkResult,
  type SandboxSessionPolicyUpdateInput,
  SandboxShareLinkSummary,
  type SandboxStatus,
  type SandboxSummary,
} from "@t3tools/contracts/sandbox";
import type { UsageSummary, UsageSummaryInput } from "@t3tools/contracts/usage";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { relayUrlConfig } from "../cloud/publicConfig.ts";
import * as SandboxInstances from "../persistence/SandboxInstances.ts";
import { resolveSharedAntigravityTokenPath } from "../provider/antigravityAuthSupport.ts";
import {
  AntigravitySyncEvents,
  type AntigravitySyncEvent,
} from "../provider/Drivers/AntigravityDriver.ts";
import { buildPairingUrl } from "../startupAccess.ts";
import * as DockerCliAdapter from "./DockerCliAdapter.ts";
import * as SandboxAdminBridge from "./SandboxAdminBridge.ts";
import * as SandboxCliCache from "./SandboxCliCache.ts";
import * as SandboxRelayLinker from "./SandboxRelayLinker.ts";

const SANDBOX_ANTIGRAVITY_BINARY_PATH = `${DockerCliAdapter.SANDBOX_CONTAINER_PATHS.cliCache}/antigravity/current/antigravity`;
const SANDBOX_CODEX_BINARY_PATH = `${DockerCliAdapter.SANDBOX_CONTAINER_PATHS.cliCache}/codex/current/bin/codex`;
const DEFAULT_GRANT_EXPIRES_IN_HOURS = 24;
const MAX_GRANT_EXPIRES_IN_HOURS = 720;
const REUSABLE_NEVER_EXPIRING_TTL_MINUTES = 10 * 365 * 24 * 60;
const MAX_PORT_ALLOCATION_ATTEMPTS = 16;
const SANDBOX_ID_SAFE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/iu;

const encodeUnknownJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));
const ShareLinksList = Schema.Array(SandboxShareLinkSummary);
const decodeShareLinks = Schema.decodeUnknownOption(Schema.fromJsonString(ShareLinksList));
const encodeShareLinks = Schema.encodeEffect(fromJsonStringPretty(ShareLinksList));

function resolveLinuxArch(hostArch: string): "x64" | "arm64" {
  return hostArch === "arm64" ? "arm64" : "x64";
}

function mapContainerState(state: string): SandboxStatus {
  switch (state.toLowerCase()) {
    case "running":
      return "running";
    case "created":
    case "restarting":
      return "starting";
    case "exited":
    case "dead":
    case "paused":
      return "stopped";
    default:
      return "error";
  }
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {};
  } catch {
    return {};
  }
}

function generateAdminToken(): string {
  return NodeCrypto.randomBytes(32).toString("base64url");
}

function containerNameForSandbox(sandboxId: SandboxId): string {
  return `bud-sandbox-${sandboxId}`;
}

function dockerHealthDetail(health: DockerCliAdapter.DockerHealthStatus): string | null {
  if (health.available) {
    return `Docker ${health.serverVersion}`;
  }
  switch (health.reason) {
    case "missing-binary":
      return "Docker CLI was not found on this host.";
    case "daemon-unavailable":
      return "Docker or OrbStack daemon is not running.";
    case "command-failed":
      return "Docker health check failed.";
  }
}

export interface SandboxImportedConversationSource {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly title: string;
  readonly messages: ReadonlyArray<SandboxImportedMessage>;
}

export class SandboxManager extends Context.Service<
  SandboxManager,
  {
    readonly health: () => Effect.Effect<SandboxDockerHealth>;
    readonly list: () => Effect.Effect<ReadonlyArray<SandboxSummary>, SandboxError>;
    readonly create: (input: SandboxCreateInput) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly rename: (input: SandboxRenameInput) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly start: (
      sandboxId: SandboxId,
      options?: { readonly relayAccessToken?: string | undefined },
    ) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly stop: (sandboxId: SandboxId) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly restart: (
      sandboxId: SandboxId,
      options?: { readonly relayAccessToken?: string | undefined },
    ) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly recreate: (
      sandboxId: SandboxId,
      options?: { readonly relayAccessToken?: string | undefined },
    ) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly delete: (
      sandboxId: SandboxId,
      options?: { readonly relayAccessToken?: string | undefined },
    ) => Effect.Effect<SandboxDeleteResult, SandboxError>;
    readonly resetWorkspaces: (sandboxId: SandboxId) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly syncNow: (sandboxId: SandboxId) => Effect.Effect<SandboxSummary, SandboxError>;
    readonly createCollaboratorGrant: (
      input: SandboxCollaboratorGrantInput,
      options?: { readonly importedConversation?: SandboxImportedConversationSource | undefined },
    ) => Effect.Effect<SandboxCollaboratorGrantResult, SandboxError>;
    readonly listCollaboratorSessions: (
      sandboxId: SandboxId,
    ) => Effect.Effect<ReadonlyArray<AuthClientSession>, SandboxError>;
    readonly updateCollaboratorModelPolicy: (
      input: SandboxSessionPolicyUpdateInput,
    ) => Effect.Effect<AuthSessionUpdateModelPolicyResult, SandboxError>;
    readonly revokeCollaboratorSession: (
      input: SandboxRevokeSessionInput,
    ) => Effect.Effect<SandboxRevokeSessionResult, SandboxError>;
    readonly revokeShareLink: (
      input: SandboxRevokeShareLinkInput,
    ) => Effect.Effect<SandboxRevokeShareLinkResult, SandboxError>;
    readonly getUsageSummary: (
      sandboxId: SandboxId,
      input: UsageSummaryInput,
    ) => Effect.Effect<UsageSummary, SandboxError>;
    readonly reconcileOnStartup: () => Effect.Effect<void>;
    readonly handleHostSyncEvent: (event: AntigravitySyncEvent) => Effect.Effect<void>;
  }
>()("t3/sandbox/SandboxManager") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const hostArch = yield* HostProcess.Architecture;
  const hostEnv = yield* HostProcess.Environment;
  const net = yield* NetService.NetService;
  const repository = yield* SandboxInstances.SandboxInstanceRepository;
  const docker = yield* DockerCliAdapter.DockerCliAdapter;
  const cliCache = yield* SandboxCliCache.SandboxCliCache;
  const relayLinker = yield* SandboxRelayLinker.SandboxRelayLinker;
  const adminBridge = yield* SandboxAdminBridge.SandboxAdminBridge;
  const configuredRelayUrl = yield* Config.option(relayUrlConfig).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const syncEvents = yield* Effect.serviceOption(AntigravitySyncEvents);
  const managerScope = yield* Effect.scope;

  const authSyncLock = yield* Semaphore.make(1);
  const hostSignedOutRef = yield* Ref.make(false);
  const explicitSignedOutRef = yield* Ref.make(false);
  const diskUsageCacheRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
  const diskUsagePendingRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const sessionCountCacheRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map());

  const sandboxesRoot = path.join(config.stateDir, "sandboxes");
  const defaultHostTokenPath = resolveSharedAntigravityTokenPath(path, homeDir);
  const hostCodexHomeDir =
    hostEnv.CODEX_HOME && hostEnv.CODEX_HOME.trim().length > 0
      ? hostEnv.CODEX_HOME.trim()
      : path.join(homeDir, ".codex");
  const defaultHostCodexAuthPath = path.join(hostCodexHomeDir, "auth.json");

  const nowIso = Effect.fnUntraced(function* () {
    return DateTime.formatIso(yield* DateTime.now);
  });

  const validateSandboxId = (sandboxId: SandboxId) => {
    if (!SANDBOX_ID_SAFE_PATTERN.test(sandboxId)) {
      return Effect.fail(
        new SandboxError({
          reason: "invalid_input",
          detail: "Invalid sandbox identifier.",
        }),
      );
    }
    return Effect.void;
  };

  const sandboxPaths = (sandboxId: SandboxId) => {
    const root = path.join(sandboxesRoot, sandboxId);
    const userdata = path.join(root, "userdata");
    return {
      root,
      adminToken: path.join(userdata, ".sandbox-admin-token"),
      environmentIdFile: path.join(root, "environment-id"),
      shareLinks: path.join(root, "share-links.json"),
      userdata,
      workspaces: path.join(root, "workspaces"),
      toolchains: path.join(root, "toolchains"),
      settings: path.join(userdata, "settings.json"),
      token: path.join(userdata, "home", ".gemini", "antigravity-acp", "antigravity-oauth-token"),
      codexAuth: path.join(userdata, "home", ".codex", "auth.json"),
      providersAntigravity: path.join(userdata, "providers", "antigravity"),
    };
  };

  const readStoredShareLinks = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    const raw = yield* fs
      .readFileString(sandboxPaths(sandboxId).shareLinks)
      .pipe(Effect.orElseSucceed(() => ""));
    if (!raw.trim()) return [] as ReadonlyArray<SandboxShareLinkSummary>;
    const decoded = decodeShareLinks(raw);
    if (Option.isNone(decoded)) return [] as ReadonlyArray<SandboxShareLinkSummary>;
    const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
    return decoded.value.filter((entry) => DateTime.toEpochMillis(entry.expiresAt) > nowMillis);
  });

  const writeStoredShareLinks = Effect.fnUntraced(function* (
    sandboxId: SandboxId,
    links: ReadonlyArray<SandboxShareLinkSummary>,
  ) {
    const encoded = yield* encodeShareLinks(links).pipe(Effect.orElseSucceed(() => "[]"));
    yield* writeSecretFile(sandboxPaths(sandboxId).shareLinks, `${encoded}\n`).pipe(Effect.ignore);
  });

  const recordShareLink = Effect.fnUntraced(function* (
    sandboxId: SandboxId,
    entry: SandboxShareLinkSummary,
  ) {
    const existing = yield* readStoredShareLinks(sandboxId);
    const next = [entry, ...existing.filter((item) => item.pairingLinkId !== entry.pairingLinkId)];
    yield* writeStoredShareLinks(sandboxId, next);
  });

  const pruneStoredShareLinks = Effect.fnUntraced(function* (
    sandboxId: SandboxId,
    livePairingLinkIds: ReadonlySet<string>,
  ) {
    const existing = yield* readStoredShareLinks(sandboxId);
    const filtered = existing.filter((item) => livePairingLinkIds.has(item.pairingLinkId));
    if (filtered.length !== existing.length) {
      yield* writeStoredShareLinks(sandboxId, filtered);
    }
  });

  const rememberSandboxEnvironmentId = Effect.fnUntraced(function* (
    sandboxId: SandboxId,
    endpoint: SandboxAdminBridge.SandboxAdminEndpoint,
  ) {
    const environmentId = yield* adminBridge
      .getEnvironmentId(endpoint)
      .pipe(Effect.orElseSucceed(() => null));
    if (environmentId) {
      yield* writeSecretFile(sandboxPaths(sandboxId).environmentIdFile, `${environmentId}\n`).pipe(
        Effect.ignore,
      );
    }
    return environmentId;
  });

  const readStoredEnvironmentId = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    const raw = yield* fs
      .readFileString(sandboxPaths(sandboxId).environmentIdFile)
      .pipe(Effect.orElseSucceed(() => ""));
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  });

  const ensureCodexCliIfPresent = Effect.fnUntraced(function* () {
    const hasCodexAuth = yield* fs
      .exists(defaultHostCodexAuthPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (!hasCodexAuth) return null;
    return yield* cliCache.ensureCodexLinuxBinary({ arch: resolveLinuxArch(hostArch) }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not prepare Linux Codex CLI cache; continuing without Codex.", {
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
  });

  const resolveImageBuildOptions = Effect.fnUntraced(function* () {
    const rootsToSearch = [import.meta.dirname, process.cwd()];
    const visited = new Set<string>();
    for (const startDir of rootsToSearch) {
      let current = path.resolve(startDir);
      while (!visited.has(current)) {
        visited.add(current);
        const dockerfilePath = path.join(current, "infra", "sandbox", "Dockerfile");
        const exists = yield* fs.exists(dockerfilePath).pipe(Effect.orElseSucceed(() => false));
        if (exists) {
          return { contextDir: current, dockerfilePath: "infra/sandbox/Dockerfile" };
        }
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    return undefined;
  });

  const waitForSandboxReady = Effect.fnUntraced(function* (
    endpoint: SandboxAdminBridge.SandboxAdminEndpoint,
  ) {
    return yield* adminBridge.waitForReady(endpoint).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning("Sandbox did not become ready before timeout.", {
          sandboxId: endpoint.sandboxId,
          cause,
        }).pipe(Effect.as(false)),
      ),
    );
  });

  const loadRecordOrFail = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    yield* validateSandboxId(sandboxId);
    const maybeRecord = yield* repository.getById(sandboxId).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not read sandbox record.",
            cause,
          }),
      ),
    );
    if (Option.isNone(maybeRecord)) {
      return yield* new SandboxError({
        reason: "not_found",
        detail: `Sandbox "${sandboxId}" was not found.`,
      });
    }
    return maybeRecord.value;
  });

  const persistRecord = Effect.fnUntraced(function* (record: SandboxRecord) {
    yield* repository.update(record).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not update sandbox record.",
            cause,
          }),
      ),
    );
  });

  // Untraced: recursive directory walk sharing scheduleDiskUsageRefresh's fiber scope.
  const computeDirectoryBytes: (dir: string) => Effect.Effect<number> = Effect.fnUntraced(
    function* (dir: string) {
      const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
      let total = 0;
      for (const entry of entries) {
        const entryPath = path.join(dir, entry);
        // Skip symlinks so disk walks cannot escape the sandbox directory or loop.
        const isLink = yield* fs.readLink(entryPath).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (isLink) continue;
        const info = yield* fs.stat(entryPath).pipe(Effect.orElseSucceed(() => null));
        if (info === null) continue;
        if (info.type === "Directory") {
          total += yield* computeDirectoryBytes(entryPath);
        } else if (info.type === "File") {
          total += Number(info.size);
        }
      }
      return total;
    },
  );

  const scheduleDiskUsageRefresh = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    const shouldRun = yield* Ref.modify(diskUsagePendingRef, (pending) => {
      if (pending.has(sandboxId)) return [false, pending] as const;
      const next = new Set(pending);
      next.add(sandboxId);
      return [true, next] as const;
    });
    if (!shouldRun) return;
    yield* Effect.forkIn(
      computeDirectoryBytes(sandboxPaths(sandboxId).root).pipe(
        Effect.flatMap((bytes) =>
          Ref.update(diskUsageCacheRef, (current) => {
            const next = new Map(current);
            next.set(sandboxId, bytes);
            return next;
          }),
        ),
        Effect.ensuring(
          Ref.update(diskUsagePendingRef, (pending) => {
            const next = new Set(pending);
            next.delete(sandboxId);
            return next;
          }),
        ),
        Effect.ignore,
      ),
      managerScope,
    );
  });

  const writeSecretFile = Effect.fnUntraced(function* (filePath: string, contents: string) {
    const directory = path.dirname(filePath);
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* fs.chmod(directory, 0o700).pipe(Effect.ignore);
    const tempPath = path.join(directory, `.tmp-${NodeCrypto.randomUUID()}`);
    yield* fs.writeFileString(tempPath, contents, { mode: 0o600 }).pipe(
      Effect.andThen(fs.chmod(tempPath, 0o600)),
      Effect.andThen(fs.rename(tempPath, filePath)),
      Effect.onError(() => fs.remove(tempPath, { force: true }).pipe(Effect.ignore)),
    );
  });

  const ensureSandboxDirs = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    const paths = sandboxPaths(sandboxId);
    yield* Effect.all([
      fs.makeDirectory(paths.root, { recursive: true, mode: 0o700 }),
      fs.makeDirectory(paths.userdata, { recursive: true, mode: 0o700 }),
      fs.makeDirectory(paths.workspaces, { recursive: true, mode: 0o755 }),
      fs.makeDirectory(paths.toolchains, { recursive: true, mode: 0o755 }),
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not prepare sandbox directories.",
            cause,
          }),
      ),
    );
    return paths;
  });

  const readOrCreateAdminToken = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    const paths = sandboxPaths(sandboxId);
    const existing = yield* fs
      .readFileString(paths.adminToken)
      .pipe(Effect.orElseSucceed(() => ""));
    const trimmed = existing.trim();
    if (trimmed.length >= 32) return trimmed;
    const token = generateAdminToken();
    yield* writeSecretFile(paths.adminToken, token).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not persist sandbox admin credential.",
            cause,
          }),
      ),
    );
    return token;
  });

  const adminEndpointFor = Effect.fnUntraced(function* (record: SandboxRecord) {
    const adminToken = yield* readOrCreateAdminToken(record.id);
    return {
      sandboxId: record.id,
      loopbackPort: record.loopbackPort,
      adminToken,
    } satisfies SandboxAdminBridge.SandboxAdminEndpoint;
  });

  const writeSandboxSettings = Effect.fnUntraced(function* (sandboxId: SandboxId, name: string) {
    const paths = sandboxPaths(sandboxId);
    const existingRaw = yield* fs
      .readFileString(paths.settings)
      .pipe(Effect.orElseSucceed(() => ""));
    const root = parseJsonObject(existingRaw);
    const existingProviders =
      typeof root.providerInstances === "object" &&
      root.providerInstances !== null &&
      !Array.isArray(root.providerInstances)
        ? { ...(root.providerInstances as Record<string, unknown>) }
        : {};
    const existingAntigravity =
      typeof existingProviders.antigravity === "object" &&
      existingProviders.antigravity !== null &&
      !Array.isArray(existingProviders.antigravity)
        ? { ...(existingProviders.antigravity as Record<string, unknown>) }
        : {};
    const existingAntigravityConfig =
      typeof existingAntigravity.config === "object" &&
      existingAntigravity.config !== null &&
      !Array.isArray(existingAntigravity.config)
        ? { ...(existingAntigravity.config as Record<string, unknown>) }
        : {};

    const hostHasCodexAuth = yield* fs
      .exists(defaultHostCodexAuthPath)
      .pipe(Effect.orElseSucceed(() => false));
    const existingCodex =
      typeof existingProviders.codex === "object" &&
      existingProviders.codex !== null &&
      !Array.isArray(existingProviders.codex)
        ? { ...(existingProviders.codex as Record<string, unknown>) }
        : {};
    const existingCodexConfig =
      typeof existingCodex.config === "object" &&
      existingCodex.config !== null &&
      !Array.isArray(existingCodex.config)
        ? { ...(existingCodex.config as Record<string, unknown>) }
        : {};

    const existingClaude =
      typeof existingProviders.claudeAgent === "object" &&
      existingProviders.claudeAgent !== null &&
      !Array.isArray(existingProviders.claudeAgent)
        ? { ...(existingProviders.claudeAgent as Record<string, unknown>) }
        : {};

    existingProviders.antigravity = {
      ...existingAntigravity,
      driver: "antigravity",
      displayName: "Antigravity",
      enabled: true,
      usageAccess: "allowed",
      config: {
        ...existingAntigravityConfig,
        enabled: true,
        authMethod: "oauth-personal",
        binaryPath: SANDBOX_ANTIGRAVITY_BINARY_PATH,
      },
    };
    existingProviders.codex = {
      ...existingCodex,
      driver: "codex",
      displayName: "Codex",
      enabled: hostHasCodexAuth,
      usageAccess: "allowed",
      config: {
        ...existingCodexConfig,
        enabled: hostHasCodexAuth,
        binaryPath: SANDBOX_CODEX_BINARY_PATH,
        homePath: DockerCliAdapter.SANDBOX_CONTAINER_PATHS.codexHome,
      },
    };
    existingProviders.claudeAgent = {
      ...existingClaude,
      driver: "claudeAgent",
      enabled: false,
      usageAccess: "denied",
    };
    const nextSettings = {
      ...root,
      environmentName: name,
      providerInstances: existingProviders,
    };
    const contents = yield* encodeUnknownJson(nextSettings).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not encode sandbox settings.",
            cause,
          }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: paths.settings,
      contents: `${contents}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not write sandbox settings.",
            cause,
          }),
      ),
    );
  });

  const copyHostTokenOneWay = Effect.fnUntraced(function* (
    sandboxId: SandboxId,
    sourceTokenPath: string,
  ) {
    const tokenBytes = yield* fs.readFileString(sourceTokenPath);
    yield* writeSecretFile(sandboxPaths(sandboxId).token, tokenBytes);
  });

  const deleteSandboxCopiedTokens = Effect.fnUntraced(function* (sandboxId: SandboxId) {
    const paths = sandboxPaths(sandboxId);
    yield* fs.remove(paths.token, { force: true }).pipe(Effect.ignore);
    const entries = yield* fs
      .readDirectory(paths.providersAntigravity)
      .pipe(Effect.orElseSucceed(() => []));
    for (const entry of entries) {
      yield* fs
        .remove(
          path.join(
            paths.providersAntigravity,
            entry,
            "antigravity-acp",
            "antigravity-oauth-token",
          ),
          {
            force: true,
          },
        )
        .pipe(Effect.ignore);
    }
  });

  const syncSandboxAuthFromHostState = Effect.fnUntraced(function* (
    sandboxId: SandboxId,
    options?: {
      readonly sourceTokenPath?: string;
      readonly trustDiskDirectly?: boolean;
    },
  ) {
    return yield* authSyncLock.withPermits(1)(
      Effect.gen(function* () {
        const sourcePath = options?.sourceTokenPath ?? defaultHostTokenPath;
        const diskHasToken = yield* fs.exists(sourcePath).pipe(Effect.orElseSucceed(() => false));
        const diskHasCodexAuth = yield* fs
          .exists(defaultHostCodexAuthPath)
          .pipe(Effect.orElseSucceed(() => false));
        if (options?.trustDiskDirectly) {
          yield* Ref.set(hostSignedOutRef, !diskHasToken);
          yield* Ref.set(explicitSignedOutRef, !diskHasToken);
        }
        const hostSignedOut = yield* Ref.get(hostSignedOutRef);
        let anySynced = false;

        if (!hostSignedOut && diskHasToken) {
          yield* copyHostTokenOneWay(sandboxId, sourcePath);
          anySynced = true;
        } else {
          yield* deleteSandboxCopiedTokens(sandboxId);
        }

        if (diskHasCodexAuth) {
          const codexAuthBytes = yield* fs.readFileString(defaultHostCodexAuthPath);
          yield* writeSecretFile(sandboxPaths(sandboxId).codexAuth, codexAuthBytes);
          anySynced = true;
        } else {
          yield* fs.remove(sandboxPaths(sandboxId).codexAuth, { force: true }).pipe(Effect.ignore);
        }

        if (anySynced) {
          return {
            authSyncStatus: "synced" as const,
            authSyncedAt: yield* nowIso(),
          };
        }
        return {
          authSyncStatus: "host-signed-out" as const,
          authSyncedAt: null,
        };
      }),
    );
  });

  const toSummary = Effect.fnUntraced(function* (record: SandboxRecord) {
    const publicUrl = record.status === "running" ? record.tunnelUrl : null;
    const diskUsage = yield* Ref.get(diskUsageCacheRef);
    const sessionCounts = yield* Ref.get(sessionCountCacheRef);
    const activeShareLinks = yield* readStoredShareLinks(record.id);
    return {
      ...record,
      publicUrl,
      diskUsageBytes: diskUsage.get(record.id) ?? null,
      activeCollaboratorSessions: sessionCounts.get(record.id) ?? 0,
      activeShareLinks,
    } satisfies SandboxSummary;
  });

  const allocateLoopbackPort = Effect.fnUntraced(function* (usedPorts: ReadonlySet<number>) {
    for (let attempt = 0; attempt < MAX_PORT_ALLOCATION_ATTEMPTS; attempt += 1) {
      const port = yield* net.reserveLoopbackPort("127.0.0.1").pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "port_allocation_failed",
              detail: "Could not allocate a free loopback port for the sandbox.",
              cause,
            }),
        ),
      );
      if (!usedPorts.has(port)) return port;
    }
    return yield* new SandboxError({
      reason: "port_allocation_failed",
      detail: "Exhausted attempts to allocate a unique loopback port.",
    });
  });

  const ensureRelayTunnel = Effect.fnUntraced(function* (
    endpoint: SandboxAdminBridge.SandboxAdminEndpoint,
    relayAccessToken?: string,
  ) {
    const linked = yield* relayLinker.ensureLinked({ endpoint, relayAccessToken }).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Sandbox relay link failed.", {
          sandboxId: endpoint.sandboxId,
          cause,
        }),
      ),
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "tunnel_failed",
            detail: cause.message,
            cause,
          }),
      ),
    );
    return linked.publicUrl;
  });

  const reconcileSingleStatus = (
    record: SandboxRecord,
    containersBySandboxId: ReadonlyMap<string, DockerCliAdapter.InspectedSandboxContainer>,
  ): SandboxStatus => {
    const inspected = containersBySandboxId.get(record.id);
    if (!inspected) return "missing";
    return mapContainerState(inspected.state);
  };

  const inspectContainersMap = Effect.fnUntraced(function* () {
    const inspected = yield* docker.inspectSandboxContainers();
    return new Map(inspected.map((entry) => [entry.sandboxId, entry]));
  });

  const health = Effect.fn("SandboxManager.health")(function* () {
    const checkedAt = yield* nowIso();
    const result = yield* docker.checkHealth().pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Docker health check failed.", { cause }).pipe(
          Effect.as({
            available: false as const,
            reason: "command-failed" as const,
          }),
        ),
      ),
    );
    return {
      available: result.available,
      detail: dockerHealthDetail(result),
      checkedAt,
    } satisfies SandboxDockerHealth;
  });

  const list = Effect.fn("SandboxManager.list")(function* () {
    const records = yield* repository.listAll().pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not list sandboxes.",
            cause,
          }),
      ),
    );
    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const reconciledRecords: Array<SandboxRecord> = [];
    for (const record of records) {
      let current = record;
      if (containersBySandboxId !== null) {
        const reconciledStatus = reconcileSingleStatus(record, containersBySandboxId);
        if (reconciledStatus !== record.status) {
          current = {
            ...record,
            status: reconciledStatus,
            ...(reconciledStatus !== "running" ? { tunnelUrl: null } : {}),
            updatedAt: yield* nowIso(),
          };
          yield* repository.update(current).pipe(Effect.ignore);
        }
      }
      if (!(yield* Ref.get(diskUsageCacheRef)).has(current.id)) {
        yield* scheduleDiskUsageRefresh(current.id);
      }
      reconciledRecords.push(current);
    }

    // Refresh live collaborator counts and prune consumed/revoked share links for running spaces.
    yield* Effect.forEach(
      reconciledRecords.filter((record) => record.status === "running"),
      (record) =>
        Effect.gen(function* () {
          const endpoint = yield* adminEndpointFor(record);
          const [sessions, liveLinkIds] = yield* Effect.all(
            [
              adminBridge.listCollaboratorSessions(endpoint).pipe(
                Effect.timeoutOption("1500 millis"),
                Effect.orElseSucceed(() => Option.none()),
              ),
              adminBridge.listActivePairingLinkIds(endpoint).pipe(
                Effect.timeoutOption("1500 millis"),
                Effect.orElseSucceed(() => Option.none()),
              ),
            ],
            { concurrency: "unbounded" },
          );
          if (Option.isSome(sessions)) {
            yield* Ref.update(sessionCountCacheRef, (current) => {
              const next = new Map(current);
              next.set(record.id, sessions.value.length);
              return next;
            });
          }
          if (Option.isSome(liveLinkIds)) {
            yield* pruneStoredShareLinks(record.id, new Set(liveLinkIds.value));
          }
        }).pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    );

    return yield* Effect.forEach(reconciledRecords, (current) => toSummary(current));
  });

  const create = Effect.fn("SandboxManager.create")(function* (input: SandboxCreateInput) {
    const dockerHealth = yield* docker.checkHealth().pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "docker_unavailable",
            detail: "Docker or OrbStack is unavailable.",
            cause,
          }),
      ),
    );
    if (!dockerHealth.available) {
      return yield* new SandboxError({
        reason: "docker_unavailable",
        detail: dockerHealthDetail(dockerHealth) ?? "Docker or OrbStack is unavailable.",
      });
    }

    const imageBuildOptions = yield* resolveImageBuildOptions();
    yield* docker.ensureImage(imageBuildOptions).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "image_build_failed",
            detail: "Sandbox Docker image is not available.",
            cause,
          }),
      ),
    );

    const existingRecords = yield* repository.listAll().pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not inspect existing sandboxes.",
            cause,
          }),
      ),
    );
    const usedPorts = new Set<number>(existingRecords.map((record) => record.loopbackPort));
    const loopbackPort = yield* allocateLoopbackPort(usedPorts);
    const sandboxId = SandboxId.make(`sb-${NodeCrypto.randomUUID().slice(0, 12)}`);
    const containerName = containerNameForSandbox(sandboxId);
    const paths = yield* ensureSandboxDirs(sandboxId);
    let containerStarted = false;
    let relayLinked = false;
    let createdEndpoint: SandboxAdminBridge.SandboxAdminEndpoint | null = null;

    return yield* Effect.gen(function* () {
      const adminToken = generateAdminToken();
      const endpoint: SandboxAdminBridge.SandboxAdminEndpoint = {
        sandboxId,
        loopbackPort,
        adminToken,
      };
      createdEndpoint = endpoint;
      yield* writeSecretFile(paths.adminToken, adminToken).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "storage_failed",
              detail: "Could not write sandbox admin credential.",
              cause,
            }),
        ),
      );

      const cliResult = yield* cliCache
        .ensureAntigravityLinuxBinary({ arch: resolveLinuxArch(hostArch) })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SandboxError({
                reason: "cli_cache_failed",
                detail: "Could not prepare Linux Antigravity CLI cache.",
                cause,
              }),
          ),
        );
      yield* ensureCodexCliIfPresent();

      yield* writeSandboxSettings(sandboxId, input.name);

      const authSync = yield* syncSandboxAuthFromHostState(sandboxId).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "storage_failed",
              detail: "Could not synchronize host Antigravity auth state.",
              cause,
            }),
        ),
      );

      yield* docker
        .createAndStartContainer({
          sandboxId,
          containerName,
          loopbackPort,
          mounts: {
            userdataDir: paths.userdata,
            workspacesDir: paths.workspaces,
            toolchainsDir: paths.toolchains,
            cliCacheDir: cliCache.cliCacheMountDir,
          },
          env: {
            T3CODE_SANDBOX_ADMIN_TOKEN_FILE:
              DockerCliAdapter.SANDBOX_CONTAINER_PATHS.adminTokenFile,
            T3_SANDBOX_ID: sandboxId,
            T3_SANDBOX_NAME: input.name,
            ...(Option.isSome(configuredRelayUrl)
              ? { T3CODE_RELAY_URL: configuredRelayUrl.value }
              : {}),
          },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SandboxError({
                reason: "container_operation_failed",
                detail: "Could not create sandbox container.",
                cause,
              }),
          ),
        );
      containerStarted = true;

      let lastError: string | null = null;
      let tunnelUrl: string | null = null;
      if (!(yield* waitForSandboxReady(endpoint))) {
        return yield* new SandboxError({
          reason: "container_operation_failed",
          detail: "Shared space server did not become ready in time.",
        });
      }
      yield* rememberSandboxEnvironmentId(sandboxId, endpoint);

      yield* adminBridge.setDisplayName(endpoint, input.name).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not push initial display name to sandbox.", {
            sandboxId,
            cause,
          }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                lastError = "Could not sync display name to shared space yet.";
              }),
            ),
          ),
        ),
      );

      tunnelUrl = yield* ensureRelayTunnel(endpoint, input.relayAccessToken);
      relayLinked = true;

      const timestamp = yield* nowIso();
      const record: SandboxRecord = {
        id: sandboxId,
        name: input.name,
        containerName,
        loopbackPort,
        tunnelUrl,
        customHttpsUrl: null,
        status: "running",
        authSyncStatus: authSync.authSyncStatus,
        authSyncedAt: authSync.authSyncedAt,
        cliVersion: cliResult.version,
        cliSyncedAt: timestamp,
        lastError,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      yield* repository.insert(record).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "storage_failed",
              detail: "Could not persist sandbox record.",
              cause,
            }),
        ),
      );
      yield* scheduleDiskUsageRefresh(sandboxId);
      return yield* toSummary(record);
    }).pipe(
      Effect.onError(() =>
        Effect.gen(function* () {
          if (relayLinked && createdEndpoint !== null) {
            yield* relayLinker.unlink(createdEndpoint).pipe(Effect.ignore);
          }
          if (containerStarted) {
            yield* docker.removeContainer(containerName, { force: true }).pipe(Effect.ignore);
          }
          yield* fs.remove(paths.root, { recursive: true, force: true }).pipe(Effect.ignore);
        }),
      ),
    );
  });

  const rename = Effect.fn("SandboxManager.rename")(function* (input: SandboxRenameInput) {
    const record = yield* loadRecordOrFail(input.sandboxId);
    yield* writeSandboxSettings(record.id, input.name);

    let lastError = record.lastError;
    if (record.status === "running") {
      const endpoint = yield* adminEndpointFor(record);
      yield* adminBridge.setDisplayName(endpoint, input.name).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "admin_bridge_failed",
              detail: "Could not update sandbox display name.",
              cause,
            }),
        ),
      );
      lastError = null;
    }

    const updated: SandboxRecord = {
      ...record,
      name: input.name,
      lastError,
      updatedAt: yield* nowIso(),
    };
    yield* persistRecord(updated);
    return yield* toSummary(updated);
  });

  const start = Effect.fn("SandboxManager.start")(function* (
    sandboxId: SandboxId,
    options?: { readonly relayAccessToken?: string | undefined },
  ) {
    const record = yield* loadRecordOrFail(sandboxId);
    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "docker_unavailable",
            detail: "Could not inspect sandbox containers.",
            cause,
          }),
      ),
    );
    if (!containersBySandboxId.has(record.id)) {
      const missingRecord: SandboxRecord = {
        ...record,
        status: "missing",
        tunnelUrl: null,
        updatedAt: yield* nowIso(),
      };
      yield* persistRecord(missingRecord);
      return yield* new SandboxError({
        reason: "container_operation_failed",
        detail: "Sandbox container is missing; use recreate to restore it.",
      });
    }

    const authSync = yield* syncSandboxAuthFromHostState(record.id).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not synchronize host Antigravity auth state.",
            cause,
          }),
      ),
    );

    yield* docker.restartContainer(record.containerName).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "container_operation_failed",
            detail: "Could not start sandbox container.",
            cause,
          }),
      ),
    );

    const endpoint = yield* adminEndpointFor(record);
    let lastError: string | null = null;
    let tunnelUrl: string | null = null;
    if (!(yield* waitForSandboxReady(endpoint))) {
      lastError = "Shared space server did not become ready in time.";
    } else {
      yield* adminBridge.setDisplayName(endpoint, record.name).pipe(Effect.ignore);
      if (authSync.authSyncStatus === "synced") {
        yield* adminBridge.refreshProviders(endpoint).pipe(Effect.ignore);
      }
      tunnelUrl = yield* ensureRelayTunnel(endpoint, options?.relayAccessToken).pipe(
        Effect.tapError((tunnelError) =>
          nowIso().pipe(
            Effect.flatMap((timestamp) =>
              persistRecord({
                ...record,
                status: "running",
                tunnelUrl: null,
                authSyncStatus: authSync.authSyncStatus,
                authSyncedAt: authSync.authSyncedAt,
                lastError: tunnelError.detail,
                updatedAt: timestamp,
              }).pipe(Effect.ignore),
            ),
          ),
        ),
      );
    }

    const updated: SandboxRecord = {
      ...record,
      status: "running",
      tunnelUrl,
      authSyncStatus: authSync.authSyncStatus,
      authSyncedAt: authSync.authSyncedAt,
      lastError,
      updatedAt: yield* nowIso(),
    };
    yield* persistRecord(updated);
    return yield* toSummary(updated);
  });

  const stop = Effect.fn("SandboxManager.stop")(function* (sandboxId: SandboxId) {
    const record = yield* loadRecordOrFail(sandboxId);

    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    let nextStatus: SandboxStatus = "stopped";
    if (containersBySandboxId !== null && !containersBySandboxId.has(record.id)) {
      nextStatus = "missing";
    } else {
      yield* docker.stopContainer(record.containerName).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "container_operation_failed",
              detail: "Could not stop sandbox container.",
              cause,
            }),
        ),
      );
    }

    const updated: SandboxRecord = {
      ...record,
      status: nextStatus,
      tunnelUrl: null,
      updatedAt: yield* nowIso(),
    };
    yield* persistRecord(updated);
    return yield* toSummary(updated);
  });

  const restart = Effect.fn("SandboxManager.restart")(function* (
    sandboxId: SandboxId,
    options?: { readonly relayAccessToken?: string | undefined },
  ) {
    return yield* start(sandboxId, options);
  });

  const recreate = Effect.fn("SandboxManager.recreate")(function* (
    sandboxId: SandboxId,
    options?: { readonly relayAccessToken?: string | undefined },
  ) {
    const record = yield* loadRecordOrFail(sandboxId);

    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "docker_unavailable",
            detail: "Could not inspect sandbox containers.",
            cause,
          }),
      ),
    );
    const existingContainer = containersBySandboxId.get(record.id);
    if (existingContainer) {
      yield* docker.removeContainer(existingContainer.containerName, { force: true }).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "container_operation_failed",
              detail: "Could not remove old sandbox container.",
              cause,
            }),
        ),
      );
    }

    const paths = yield* ensureSandboxDirs(record.id);
    const adminToken = yield* readOrCreateAdminToken(record.id);
    const cliResult = yield* cliCache
      .ensureAntigravityLinuxBinary({ arch: resolveLinuxArch(hostArch) })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "cli_cache_failed",
              detail: "Could not prepare Linux Antigravity CLI cache.",
              cause,
            }),
        ),
      );
    yield* ensureCodexCliIfPresent();

    yield* writeSandboxSettings(record.id, record.name);
    const authSync = yield* syncSandboxAuthFromHostState(record.id).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not synchronize host Antigravity auth state.",
            cause,
          }),
      ),
    );

    yield* docker
      .createAndStartContainer({
        sandboxId: record.id,
        containerName: record.containerName,
        loopbackPort: record.loopbackPort,
        mounts: {
          userdataDir: paths.userdata,
          workspacesDir: paths.workspaces,
          toolchainsDir: paths.toolchains,
          cliCacheDir: cliCache.cliCacheMountDir,
        },
        env: {
          T3CODE_SANDBOX_ADMIN_TOKEN_FILE: DockerCliAdapter.SANDBOX_CONTAINER_PATHS.adminTokenFile,
          T3_SANDBOX_ID: record.id,
          T3_SANDBOX_NAME: record.name,
          ...(Option.isSome(configuredRelayUrl)
            ? { T3CODE_RELAY_URL: configuredRelayUrl.value }
            : {}),
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "container_operation_failed",
              detail: "Could not recreate sandbox container.",
              cause,
            }),
        ),
      );

    const endpoint = { sandboxId: record.id, loopbackPort: record.loopbackPort, adminToken };
    let lastError: string | null = null;
    let tunnelUrl: string | null = null;
    if (!(yield* waitForSandboxReady(endpoint))) {
      lastError = "Shared space server did not become ready in time.";
    } else {
      yield* adminBridge.setDisplayName(endpoint, record.name).pipe(Effect.ignore);
      if (authSync.authSyncStatus === "synced") {
        yield* adminBridge.refreshProviders(endpoint).pipe(Effect.ignore);
      }
      tunnelUrl = yield* ensureRelayTunnel(endpoint, options?.relayAccessToken).pipe(
        Effect.tapError((tunnelError) =>
          nowIso().pipe(
            Effect.flatMap((timestamp) =>
              persistRecord({
                ...record,
                status: "running",
                tunnelUrl: null,
                authSyncStatus: authSync.authSyncStatus,
                authSyncedAt: authSync.authSyncedAt,
                cliVersion: cliResult.version,
                cliSyncedAt: timestamp,
                lastError: tunnelError.detail,
                updatedAt: timestamp,
              }).pipe(Effect.ignore),
            ),
          ),
        ),
      );
    }

    const timestamp = yield* nowIso();
    const updated: SandboxRecord = {
      ...record,
      status: "running",
      tunnelUrl,
      authSyncStatus: authSync.authSyncStatus,
      authSyncedAt: authSync.authSyncedAt,
      cliVersion: cliResult.version,
      cliSyncedAt: timestamp,
      lastError,
      updatedAt: timestamp,
    };
    yield* persistRecord(updated);
    yield* scheduleDiskUsageRefresh(record.id);
    return yield* toSummary(updated);
  });

  const deleteSandbox = Effect.fn("SandboxManager.delete")(function* (
    sandboxId: SandboxId,
    options?: { readonly relayAccessToken?: string | undefined },
  ) {
    const record = yield* loadRecordOrFail(sandboxId);
    const storedEnvironmentId = yield* readStoredEnvironmentId(record.id);

    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const existing = containersBySandboxId?.get(record.id);
    const containerRunning =
      existing !== undefined && mapContainerState(existing.state) === "running";
    yield* adminEndpointFor(record).pipe(
      Effect.flatMap((endpoint) =>
        relayLinker.unlink(endpoint, {
          relayAccessToken: options?.relayAccessToken,
          environmentId: storedEnvironmentId,
          containerRunning,
        }),
      ),
      Effect.ignore,
    );
    if (existing) {
      yield* docker.removeContainer(existing.containerName, { force: true }).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "container_operation_failed",
              detail: "Could not remove sandbox container.",
              cause,
            }),
        ),
      );
    }

    yield* fs.remove(sandboxPaths(record.id).root, { recursive: true, force: true }).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not remove sandbox storage directory.",
            cause,
          }),
      ),
    );
    yield* repository.deleteById(record.id).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not delete sandbox record.",
            cause,
          }),
      ),
    );
    yield* Ref.update(diskUsageCacheRef, (current) => {
      const next = new Map(current);
      next.delete(record.id);
      return next;
    });
    yield* Ref.update(sessionCountCacheRef, (current) => {
      const next = new Map(current);
      next.delete(record.id);
      return next;
    });
    return { sandboxId: record.id, deleted: true } satisfies SandboxDeleteResult;
  });

  const resetWorkspaces = Effect.fn("SandboxManager.resetWorkspaces")(function* (
    sandboxId: SandboxId,
  ) {
    const record = yield* loadRecordOrFail(sandboxId);
    const paths = sandboxPaths(record.id);
    yield* Effect.gen(function* () {
      const entries = yield* fs
        .readDirectory(paths.workspaces)
        .pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries) {
        yield* fs.remove(path.join(paths.workspaces, entry), { recursive: true, force: true });
      }
      yield* fs.makeDirectory(paths.workspaces, { recursive: true, mode: 0o755 });
    }).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not reset sandbox workspaces.",
            cause,
          }),
      ),
    );
    yield* scheduleDiskUsageRefresh(record.id);
    return yield* toSummary(record);
  });

  const syncNow = Effect.fn("SandboxManager.syncNow")(function* (sandboxId: SandboxId) {
    const record = yield* loadRecordOrFail(sandboxId);
    const cliResult = yield* cliCache
      .ensureAntigravityLinuxBinary({ arch: resolveLinuxArch(hostArch) })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "cli_cache_failed",
              detail: "Could not synchronize Linux Antigravity CLI cache.",
              cause,
            }),
        ),
      );
    yield* ensureCodexCliIfPresent();

    yield* writeSandboxSettings(record.id, record.name);
    const authSync = yield* syncSandboxAuthFromHostState(record.id, {
      trustDiskDirectly: true,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "storage_failed",
            detail: "Could not synchronize host Antigravity auth state.",
            cause,
          }),
      ),
    );

    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const status =
      containersBySandboxId !== null
        ? reconcileSingleStatus(record, containersBySandboxId)
        : record.status;

    let lastError: string | null = null;
    if (status === "running") {
      const endpoint = yield* adminEndpointFor(record);
      if (authSync.authSyncStatus === "synced") {
        yield* adminBridge.refreshProviders(endpoint, { refreshModels: true }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not refresh providers after sandbox sync.", {
              sandboxId: record.id,
              cause,
            }).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  lastError = "Could not refresh providers on running sandbox.";
                }),
              ),
            ),
          ),
        );
      } else {
        yield* adminBridge.logoutAntigravity(endpoint).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not log out running sandbox during sync.", {
              sandboxId: record.id,
              cause,
            }).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  lastError = "Could not clear Antigravity session on running sandbox.";
                }),
              ),
            ),
          ),
        );
      }
    }

    const timestamp = yield* nowIso();
    const updated: SandboxRecord = {
      ...record,
      status,
      authSyncStatus: authSync.authSyncStatus,
      authSyncedAt: authSync.authSyncedAt,
      cliVersion: cliResult.version,
      cliSyncedAt: timestamp,
      lastError,
      updatedAt: timestamp,
    };
    yield* persistRecord(updated);
    yield* scheduleDiskUsageRefresh(record.id);
    return yield* toSummary(updated);
  });

  const createCollaboratorGrant = Effect.fn("SandboxManager.createCollaboratorGrant")(function* (
    input: SandboxCollaboratorGrantInput,
    options?: { readonly importedConversation?: SandboxImportedConversationSource | undefined },
  ) {
    const neverExpires = input.expiresInHours === null || input.maxSessionExpiresAt === null;
    const now = yield* DateTime.now;
    const nowMillis = DateTime.toEpochMillis(now);
    const maxAllowedMillis = nowMillis + MAX_GRANT_EXPIRES_IN_HOURS * 60 * 60 * 1000;

    let expiresInHours: number | null = null;
    let maxSessionExpiresAt: DateTime.Utc | null = null;
    if (!neverExpires) {
      expiresInHours = input.expiresInHours ?? DEFAULT_GRANT_EXPIRES_IN_HOURS;
      if (
        !Number.isInteger(expiresInHours) ||
        expiresInHours < 1 ||
        expiresInHours > MAX_GRANT_EXPIRES_IN_HOURS
      ) {
        return yield* new SandboxError({
          reason: "invalid_input",
          detail: `expiresInHours must be between 1 and ${MAX_GRANT_EXPIRES_IN_HOURS}.`,
        });
      }
      maxSessionExpiresAt =
        input.maxSessionExpiresAt ?? DateTime.add(now, { hours: expiresInHours });
      const maxSessionMillis = DateTime.toEpochMillis(maxSessionExpiresAt);
      if (maxSessionMillis <= nowMillis || maxSessionMillis > maxAllowedMillis) {
        return yield* new SandboxError({
          reason: "invalid_input",
          detail: "maxSessionExpiresAt must be in the future and at most 30 days ahead.",
        });
      }
    }

    const record = yield* loadRecordOrFail(input.sandboxId);
    if (record.status !== "running") {
      return yield* new SandboxError({
        reason: "container_operation_failed",
        detail: "Shared space must be running before creating a share link.",
      });
    }

    const endpoint = yield* adminEndpointFor(record);
    let publicUrl = record.tunnelUrl;
    if (!publicUrl) {
      const linkState = yield* adminBridge
        .getCloudLinkState(endpoint)
        .pipe(Effect.orElseSucceed(() => null));
      const linkedPublicUrl = SandboxRelayLinker.extractPublicUrlFromLinkState(linkState);
      if (linkedPublicUrl !== null) {
        publicUrl = linkedPublicUrl;
        yield* persistRecord({
          ...record,
          tunnelUrl: publicUrl,
          updatedAt: yield* nowIso(),
        }).pipe(Effect.ignore);
      }
    }
    if (!publicUrl) {
      return yield* new SandboxError({
        reason: "tunnel_failed",
        detail:
          "Shared space is not linked to your Bud Code domain yet. Sign in and start or recreate the shared space.",
      });
    }

    let importedThreadId: ThreadId | undefined;
    if (options?.importedConversation !== undefined) {
      const firstAllowedEntry = input.modelPolicy.allowedModels[0];
      const firstAllowedModel = firstAllowedEntry?.models[0];
      if (!firstAllowedEntry || !firstAllowedModel) {
        return yield* new SandboxError({
          reason: "invalid_input",
          detail: "At least one allowed model must be selected to share a conversation.",
        });
      }
      const imported = yield* adminBridge
        .importConversation(endpoint, {
          sourceEnvironmentId: options.importedConversation.sourceEnvironmentId,
          sourceThreadId: options.importedConversation.sourceThreadId,
          handoffId: `share-${NodeCrypto.randomUUID().slice(0, 12)}`,
          title: options.importedConversation.title,
          modelSelection: {
            instanceId: ProviderInstanceId.make(
              firstAllowedEntry.providerKind === "codex" ? "codex" : "antigravity",
            ),
            model: firstAllowedModel,
          },
          messages: options.importedConversation.messages,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SandboxError({
                reason: "admin_bridge_failed",
                detail: "Could not copy thread conversation into the shared space.",
                cause,
              }),
          ),
        );
      importedThreadId = imported.threadId;
    }

    const includeTerminal = input.includeTerminal ?? true;
    const scopes = includeTerminal
      ? [...AuthCollaboratorClientScopes, ...AuthCollaboratorTerminalScopes]
      : [...AuthCollaboratorClientScopes];
    const ttlMinutes =
      expiresInHours === null ? REUSABLE_NEVER_EXPIRING_TTL_MINUTES : expiresInHours * 60;
    const credential = yield* adminBridge
      .createCollaboratorPairingCredential(endpoint, {
        ...(input.label !== undefined ? { label: input.label } : {}),
        scopes,
        modelPolicy: input.modelPolicy,
        maxSessionExpiresAt,
        ttlMinutes,
        reusable: true,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "admin_bridge_failed",
              detail: "Could not create collaborator pairing link on shared space.",
              cause,
            }),
        ),
      );

    const issuedExpiryMillis = DateTime.toEpochMillis(credential.expiresAt);
    const effectiveExpiryMillis =
      maxSessionExpiresAt !== null && expiresInHours !== null
        ? Math.min(
            issuedExpiryMillis,
            DateTime.toEpochMillis(DateTime.add(now, { hours: expiresInHours })),
            DateTime.toEpochMillis(maxSessionExpiresAt),
          )
        : issuedExpiryMillis;

    const pairingUrl = buildPairingUrl(publicUrl, credential.credential);
    const expiresAt = DateTime.makeUnsafe(effectiveExpiryMillis);
    yield* recordShareLink(record.id, {
      pairingLinkId: credential.id,
      pairingUrl,
      ...(input.label !== undefined ? { label: input.label } : {}),
      createdAt: DateTime.formatIso(now),
      expiresAt,
      maxSessionExpiresAt,
      modelPolicy: input.modelPolicy,
    });

    return {
      sandboxId: record.id,
      pairingLinkId: credential.id,
      credential: credential.credential,
      pairingUrl,
      ...(input.label !== undefined ? { label: input.label } : {}),
      expiresAt,
      maxSessionExpiresAt,
      scopes,
      modelPolicy: input.modelPolicy,
      ...(importedThreadId !== undefined ? { importedThreadId } : {}),
    } satisfies SandboxCollaboratorGrantResult;
  });

  const listCollaboratorSessions = Effect.fn("SandboxManager.listCollaboratorSessions")(function* (
    sandboxId: SandboxId,
  ) {
    const record = yield* loadRecordOrFail(sandboxId);
    const endpoint = yield* adminEndpointFor(record);
    const sessions = yield* adminBridge.listCollaboratorSessions(endpoint).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "admin_bridge_failed",
            detail: "Could not list collaborator sessions.",
            cause,
          }),
      ),
    );
    yield* adminBridge.listActivePairingLinkIds(endpoint).pipe(
      Effect.flatMap((liveIds) => pruneStoredShareLinks(record.id, new Set(liveIds))),
      Effect.ignore,
    );
    yield* Ref.update(sessionCountCacheRef, (current) => {
      const next = new Map(current);
      next.set(record.id, sessions.length);
      return next;
    });
    return sessions;
  });

  const updateCollaboratorModelPolicy = Effect.fn("SandboxManager.updateCollaboratorModelPolicy")(
    function* (input: SandboxSessionPolicyUpdateInput) {
      const record = yield* loadRecordOrFail(input.sandboxId);
      const endpoint = yield* adminEndpointFor(record);
      return yield* adminBridge
        .updateCollaboratorModelPolicy(endpoint, {
          sessionId: input.sessionId,
          modelPolicy: input.modelPolicy,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SandboxError({
                reason: "admin_bridge_failed",
                detail: "Could not update collaborator model policy.",
                cause,
              }),
          ),
        );
    },
  );

  const revokeCollaboratorSession = Effect.fn("SandboxManager.revokeCollaboratorSession")(
    function* (input: SandboxRevokeSessionInput) {
      const record = yield* loadRecordOrFail(input.sandboxId);
      const endpoint = yield* adminEndpointFor(record);
      const revoked = yield* adminBridge.revokeCollaboratorSession(endpoint, input.sessionId).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({
              reason: "admin_bridge_failed",
              detail: "Could not revoke collaborator session.",
              cause,
            }),
        ),
      );
      if (revoked) {
        yield* Ref.update(sessionCountCacheRef, (current) => {
          const existing = current.get(record.id) ?? 0;
          const next = new Map(current);
          next.set(record.id, Math.max(0, existing - 1));
          return next;
        });
      }
      return {
        sandboxId: record.id,
        sessionId: input.sessionId,
        revoked,
      } satisfies SandboxRevokeSessionResult;
    },
  );

  const revokeShareLink = Effect.fn("SandboxManager.revokeShareLink")(function* (
    input: SandboxRevokeShareLinkInput,
  ) {
    const record = yield* loadRecordOrFail(input.sandboxId);
    let revoked = false;
    if (record.status === "running") {
      const endpoint = yield* adminEndpointFor(record);
      revoked = yield* adminBridge
        .revokePairingLink(endpoint, input.pairingLinkId)
        .pipe(Effect.orElseSucceed(() => false));
    }
    const existing = yield* readStoredShareLinks(record.id);
    const filtered = existing.filter((item) => item.pairingLinkId !== input.pairingLinkId);
    if (filtered.length !== existing.length) {
      revoked = true;
      yield* writeStoredShareLinks(record.id, filtered);
    }
    return {
      sandboxId: record.id,
      pairingLinkId: input.pairingLinkId,
      revoked,
    } satisfies SandboxRevokeShareLinkResult;
  });

  const getUsageSummary = Effect.fn("SandboxManager.getUsageSummary")(function* (
    sandboxId: SandboxId,
    input: UsageSummaryInput,
  ) {
    const record = yield* loadRecordOrFail(sandboxId);
    const endpoint = yield* adminEndpointFor(record);
    return yield* adminBridge.getUsageSummary(endpoint, input).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxError({
            reason: "admin_bridge_failed",
            detail: "Could not read usage summary from sandbox.",
            cause,
          }),
      ),
    );
  });

  const syncAllSignedIn = Effect.fnUntraced(function* (tokenPath: string) {
    const initialRecords = yield* repository.listAll().pipe(Effect.orElseSucceed(() => []));
    const candidateIds = initialRecords.map((record) => record.id);
    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const runningTargets = yield* authSyncLock.withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.set(explicitSignedOutRef, false);
        yield* Ref.set(hostSignedOutRef, false);
        const sourcePath = (yield* fs.exists(tokenPath).pipe(Effect.orElseSucceed(() => false)))
          ? tokenPath
          : defaultHostTokenPath;
        if (!(yield* fs.exists(sourcePath).pipe(Effect.orElseSucceed(() => false)))) {
          return [] as Array<SandboxRecord>;
        }
        const timestamp = yield* nowIso();
        const targets: Array<SandboxRecord> = [];
        for (const sandboxId of candidateIds) {
          const maybeCurrent = yield* repository
            .getById(sandboxId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(maybeCurrent)) continue;
          const current = maybeCurrent.value;
          const status =
            containersBySandboxId !== null
              ? reconcileSingleStatus(current, containersBySandboxId)
              : current.status;
          const updated: SandboxRecord = {
            ...current,
            status,
            authSyncStatus: "synced",
            authSyncedAt: timestamp,
            updatedAt: timestamp,
          };
          const saved = yield* copyHostTokenOneWay(current.id, sourcePath).pipe(
            Effect.andThen(repository.update(updated)),
            Effect.orElseSucceed(() => false),
          );
          if (saved && status === "running") {
            targets.push(updated);
          }
        }
        return targets;
      }),
    );
    for (const record of runningTargets) {
      yield* adminEndpointFor(record).pipe(
        Effect.flatMap((endpoint) => adminBridge.refreshProviders(endpoint)),
        Effect.catch((cause) =>
          Effect.logWarning("Could not refresh sandbox after host sign-in.", {
            sandboxId: record.id,
            cause,
          }),
        ),
      );
    }
  });

  const syncAllSignedOut = Effect.fnUntraced(function* () {
    const initialRecords = yield* repository.listAll().pipe(Effect.orElseSucceed(() => []));
    const candidateIds = initialRecords.map((record) => record.id);
    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const runningTargets = yield* authSyncLock.withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.set(explicitSignedOutRef, true);
        yield* Ref.set(hostSignedOutRef, true);
        const timestamp = yield* nowIso();
        const targets: Array<SandboxRecord> = [];
        for (const sandboxId of candidateIds) {
          const maybeCurrent = yield* repository
            .getById(sandboxId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(maybeCurrent)) continue;
          const current = maybeCurrent.value;
          const status =
            containersBySandboxId !== null
              ? reconcileSingleStatus(current, containersBySandboxId)
              : current.status;
          yield* deleteSandboxCopiedTokens(current.id);
          const updated: SandboxRecord = {
            ...current,
            status,
            authSyncStatus: "host-signed-out",
            authSyncedAt: null,
            updatedAt: timestamp,
          };
          const saved = yield* repository.update(updated).pipe(Effect.orElseSucceed(() => false));
          if (saved && status === "running") {
            targets.push(updated);
          }
        }
        return targets;
      }),
    );
    for (const record of runningTargets) {
      yield* adminEndpointFor(record).pipe(
        Effect.flatMap((endpoint) => adminBridge.logoutAntigravity(endpoint)),
        Effect.catch((cause) =>
          Effect.logWarning("Could not log out running sandbox after host sign-out.", {
            sandboxId: record.id,
            cause,
          }),
        ),
      );
    }
  });

  const syncAllCliVersion = Effect.fnUntraced(function* (version: string) {
    const cliResult = yield* cliCache
      .ensureAntigravityLinuxBinary({ arch: resolveLinuxArch(hostArch), targetVersion: version })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not update Linux Antigravity CLI cache.", {
            version,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
    if (cliResult === null) return;
    const initialRecords = yield* repository.listAll().pipe(Effect.orElseSucceed(() => []));
    const candidateIds = initialRecords.map((record) => record.id);
    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const runningTargets = yield* authSyncLock.withPermits(1)(
      Effect.gen(function* () {
        const timestamp = yield* nowIso();
        const targets: Array<SandboxRecord> = [];
        for (const sandboxId of candidateIds) {
          const maybeCurrent = yield* repository
            .getById(sandboxId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(maybeCurrent)) continue;
          const current = maybeCurrent.value;
          const status =
            containersBySandboxId !== null
              ? reconcileSingleStatus(current, containersBySandboxId)
              : current.status;
          const updated: SandboxRecord = {
            ...current,
            status,
            cliVersion: cliResult.version,
            cliSyncedAt: timestamp,
            updatedAt: timestamp,
          };
          const saved = yield* repository.update(updated).pipe(Effect.orElseSucceed(() => false));
          if (saved && status === "running") {
            targets.push(updated);
          }
        }
        return targets;
      }),
    );
    for (const record of runningTargets) {
      yield* adminEndpointFor(record).pipe(
        Effect.flatMap((endpoint) =>
          adminBridge.refreshProviders(endpoint, { refreshModels: true }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Could not refresh sandbox after CLI version change.", {
            sandboxId: record.id,
            cause,
          }),
        ),
      );
    }
  });

  const handleHostSyncEvent = Effect.fn("SandboxManager.handleHostSyncEvent")(function* (
    event: AntigravitySyncEvent,
  ) {
    switch (event._tag) {
      case "SignedIn":
        yield* syncAllSignedIn(event.tokenPath);
        return;
      case "SignedOut":
        yield* syncAllSignedOut();
        return;
      case "CliVersionChanged":
        yield* syncAllCliVersion(event.version);
        return;
    }
  });

  const reconcileOnStartup = Effect.fn("SandboxManager.reconcileOnStartup")(function* () {
    const dockerHealth = yield* docker.checkHealth().pipe(
      Effect.orElseSucceed(() => ({
        available: false as const,
        reason: "command-failed" as const,
      })),
    );
    if (!dockerHealth.available) {
      yield* Effect.logWarning("Skipping sandbox startup reconciliation; Docker is unavailable.");
      return;
    }
    const initialRecords = yield* repository.listAll().pipe(Effect.orElseSucceed(() => []));
    if (initialRecords.length === 0) return;
    const candidateIds = initialRecords.map((record) => record.id);

    const containersBySandboxId = yield* inspectContainersMap().pipe(
      Effect.orElseSucceed(() => null),
    );
    const cachedCli = yield* cliCache
      .ensureAntigravityLinuxBinary({ arch: resolveLinuxArch(hostArch) })
      .pipe(Effect.orElseSucceed(() => null));

    for (const sandboxId of candidateIds) {
      const maybeCurrent = yield* repository
        .getById(sandboxId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(maybeCurrent)) continue;
      const current = maybeCurrent.value;

      const reconciledStatus =
        containersBySandboxId !== null
          ? reconcileSingleStatus(current, containersBySandboxId)
          : current.status;
      let tunnelUrl =
        containersBySandboxId !== null
          ? reconciledStatus === "running"
            ? current.tunnelUrl
            : null
          : current.tunnelUrl;
      if (containersBySandboxId !== null && reconciledStatus === "running") {
        const linkState = yield* adminEndpointFor(current).pipe(
          Effect.flatMap((endpoint) => adminBridge.getCloudLinkState(endpoint)),
          Effect.orElseSucceed(() => null),
        );
        const linkedPublicUrl = SandboxRelayLinker.extractPublicUrlFromLinkState(linkState);
        if (linkedPublicUrl !== null) {
          tunnelUrl = linkedPublicUrl;
        }
      }

      const reconciled = yield* authSyncLock.withPermits(1)(
        Effect.gen(function* () {
          const maybeLatest = yield* repository
            .getById(sandboxId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(maybeLatest)) return null;
          const latest = maybeLatest.value;
          const diskHasToken = yield* fs
            .exists(defaultHostTokenPath)
            .pipe(Effect.orElseSucceed(() => false));
          const hasExplicitSignedOut = yield* Ref.get(explicitSignedOutRef);
          // Re-check live refs and disk inside the lock so a concurrent SignedIn is never overwritten.
          if (!hasExplicitSignedOut) {
            yield* Ref.set(hostSignedOutRef, !diskHasToken);
          }
          const shouldCopy = !(yield* Ref.get(hostSignedOutRef)) && diskHasToken;
          let authSyncStatus = latest.authSyncStatus;
          let authSyncedAt = latest.authSyncedAt;
          if (shouldCopy) {
            const copied = yield* copyHostTokenOneWay(latest.id, defaultHostTokenPath).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
            if (copied) {
              authSyncStatus = "synced";
              authSyncedAt = yield* nowIso();
            }
          } else {
            yield* deleteSandboxCopiedTokens(latest.id);
            authSyncStatus = "host-signed-out";
            authSyncedAt = null;
          }
          const timestamp = yield* nowIso();
          const updated: SandboxRecord = {
            ...latest,
            status: reconciledStatus,
            tunnelUrl,
            authSyncStatus,
            authSyncedAt,
            ...(cachedCli !== null
              ? { cliVersion: cachedCli.version, cliSyncedAt: timestamp }
              : {}),
            updatedAt: timestamp,
          };
          yield* repository.update(updated).pipe(Effect.ignore);
          return { previousCliVersion: latest.cliVersion, updated };
        }),
      );
      if (reconciled === null) continue;
      yield* scheduleDiskUsageRefresh(reconciled.updated.id);

      if (reconciledStatus === "running") {
        yield* adminEndpointFor(reconciled.updated).pipe(
          Effect.flatMap((endpoint) =>
            reconciled.updated.authSyncStatus === "synced"
              ? adminBridge.refreshProviders(endpoint, {
                  refreshModels:
                    cachedCli !== null && cachedCli.version !== reconciled.previousCliVersion,
                })
              : adminBridge.logoutAntigravity(endpoint),
          ),
          Effect.ignore,
        );
      }
    }
  });

  if (Option.isSome(syncEvents)) {
    yield* Effect.forkIn(
      Stream.runForEach(syncEvents.value.changes, handleHostSyncEvent),
      managerScope,
      { startImmediately: true },
    );
  }

  return SandboxManager.of({
    health,
    list,
    create,
    rename,
    start,
    stop,
    restart,
    recreate,
    delete: deleteSandbox,
    resetWorkspaces,
    syncNow,
    createCollaboratorGrant,
    listCollaboratorSessions,
    updateCollaboratorModelPolicy,
    revokeCollaboratorSession,
    revokeShareLink,
    getUsageSummary,
    reconcileOnStartup,
    handleHostSyncEvent,
  });
});

export const layer = Layer.effect(SandboxManager, make);
