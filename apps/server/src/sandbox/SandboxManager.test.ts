import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthCollaboratorClientScopes,
  AuthCollaboratorTerminalScopes,
  type AuthClientSession,
  type AuthGrantScope,
  type AuthModelPolicy,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SandboxError, SandboxId } from "@t3tools/contracts/sandbox";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import migration184 from "../persistence/Migrations/184_SandboxInstances.ts";
import * as SandboxInstances from "../persistence/SandboxInstances.ts";
import * as AntigravityDriver from "../provider/Drivers/AntigravityDriver.ts";
import * as DockerCliAdapter from "./DockerCliAdapter.ts";
import * as SandboxAdminBridge from "./SandboxAdminBridge.ts";
import * as SandboxCliCache from "./SandboxCliCache.ts";
import * as SandboxManager from "./SandboxManager.ts";
import * as SandboxRelayLinker from "./SandboxRelayLinker.ts";

const isSandboxError = Schema.is(SandboxError);

const MODEL_POLICY: AuthModelPolicy = {
  allowedModels: [
    {
      providerKind: ProviderDriverKind.make("antigravity"),
      models: ["gemini-4-neon-medium"],
    },
  ],
};

interface HarnessState {
  dockerHealth: DockerCliAdapter.DockerHealthStatus;
  containers: Map<string, DockerCliAdapter.InspectedSandboxContainer>;
  createdSpecs: Array<DockerCliAdapter.SandboxContainerSpec>;
  stoppedContainers: Array<string>;
  restartedContainers: Array<string>;
  removedContainers: Array<{ readonly name: string; readonly force: boolean }>;
  linkedUrls: Map<string, string>;
  linkCalls: Array<SandboxRelayLinker.EnsureSandboxRelayLinkInput>;
  unlinkCalls: Array<SandboxId>;
  cliVersion: string;
  cliCacheCalls: Array<SandboxCliCache.EnsureAntigravityLinuxBinaryInput>;
  displayNameCalls: Array<{ readonly sandboxId: SandboxId; readonly name: string }>;
  readyCalls: Array<SandboxId>;
  bridgeOrder: Array<string>;
  refreshCalls: Array<{ readonly sandboxId: SandboxId; readonly refreshModels: boolean }>;
  failNextTunnel?: boolean;
  logoutCalls: Array<SandboxId>;
  importedConversations: Array<{
    readonly sandboxId: SandboxId;
    readonly title: string;
    readonly messageCount: number;
  }>;
  pairingCalls: Array<{
    readonly sandboxId: SandboxId;
    readonly label?: string;
    readonly scopes: ReadonlyArray<AuthGrantScope>;
    readonly modelPolicy: AuthModelPolicy;
    readonly maxSessionExpiresAt?: DateTime.Utc | null;
  }>;
  policyUpdates: Array<{
    readonly sandboxId: SandboxId;
    readonly sessionId: AuthSessionId;
    readonly modelPolicy: AuthModelPolicy | null;
  }>;
  revokedSessions: Array<{ readonly sandboxId: SandboxId; readonly sessionId: AuthSessionId }>;
  sessionsBySandbox: Map<string, ReadonlyArray<AuthClientSession>>;
  onLogout?: (sandboxId: SandboxId) => Effect.Effect<void>;
  onRefresh?: (sandboxId: SandboxId) => Effect.Effect<void>;
  inspectError?: DockerCliAdapter.DockerCliError;
  onInspectContainers?: () => Effect.Effect<void>;
}

const makeHarness = Effect.fn("SandboxManagerTest.makeHarness")(function* (
  options: {
    readonly initialHostToken?: string;
    readonly dockerHealth?: DockerCliAdapter.DockerHealthStatus;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "bud-sandbox-manager-test-" });
  const homeDir = path.join(root, "home");
  const baseDir = path.join(root, "t3");
  const hostTokenPath = path.join(homeDir, ".gemini", "antigravity-acp", "antigravity-oauth-token");
  yield* fs.makeDirectory(path.dirname(hostTokenPath), { recursive: true, mode: 0o700 });
  if (options.initialHostToken !== undefined) {
    yield* fs.writeFileString(hostTokenPath, options.initialHostToken, { mode: 0o600 });
  }

  const serverConfig = ServerConfig.layerTest(root, baseDir);

  const stateDir = path.join(baseDir, "userdata");
  const cliCacheMountDir = path.join(stateDir, "sandboxes", "cli-cache");
  const antigravityCacheDir = path.join(cliCacheMountDir, "antigravity");

  const state: HarnessState = {
    dockerHealth: options.dockerHealth ?? { available: true, serverVersion: "27.0.0" },
    containers: new Map(),
    createdSpecs: [],
    stoppedContainers: [],
    restartedContainers: [],
    removedContainers: [],
    linkedUrls: new Map(),
    linkCalls: [],
    unlinkCalls: [],
    cliVersion: "1.6.4",
    cliCacheCalls: [],
    displayNameCalls: [],
    readyCalls: [],
    bridgeOrder: [],
    refreshCalls: [],
    logoutCalls: [],
    importedConversations: [],
    pairingCalls: [],
    policyUpdates: [],
    revokedSessions: [],
    sessionsBySandbox: new Map(),
  };

  let nextPort = 44100;
  let nextTunnelIndex = 1;

  const dockerLayer = Layer.succeed(
    DockerCliAdapter.DockerCliAdapter,
    DockerCliAdapter.DockerCliAdapter.of({
      checkHealth: () => Effect.succeed(state.dockerHealth),
      ensureImage: () =>
        Effect.succeed({ image: DockerCliAdapter.DEFAULT_SANDBOX_IMAGE, built: false }),
      createAndStartContainer: (spec) =>
        Effect.sync(() => {
          state.createdSpecs.push(spec);
          const containerId = `cid-${state.createdSpecs.length}`;
          state.containers.set(spec.sandboxId, {
            containerId,
            containerName: spec.containerName,
            sandboxId: spec.sandboxId,
            image: spec.image ?? DockerCliAdapter.DEFAULT_SANDBOX_IMAGE,
            state: "running",
            status: "Up 1 second",
            ports: `127.0.0.1:${spec.loopbackPort}->3773/tcp`,
          });
          return { containerId, containerName: spec.containerName, sandboxId: spec.sandboxId };
        }),
      stopContainer: (name) =>
        Effect.sync(() => {
          state.stoppedContainers.push(name);
          for (const [id, container] of state.containers) {
            if (container.containerName === name) {
              state.containers.set(id, { ...container, state: "exited", status: "Exited (0)" });
            }
          }
        }),
      restartContainer: (name) =>
        Effect.sync(() => {
          state.restartedContainers.push(name);
          for (const [id, container] of state.containers) {
            if (container.containerName === name) {
              state.containers.set(id, { ...container, state: "running", status: "Up 1 second" });
            }
          }
        }),
      removeContainer: (name, opts) =>
        Effect.sync(() => {
          state.removedContainers.push({ name, force: opts?.force === true });
          for (const [id, container] of state.containers) {
            if (container.containerName === name) {
              state.containers.delete(id);
            }
          }
        }),
      inspectSandboxContainers: () =>
        Effect.gen(function* () {
          if (state.onInspectContainers) {
            yield* state.onInspectContainers();
          }
          if (state.inspectError) {
            return yield* state.inspectError;
          }
          return Array.from(state.containers.values());
        }),
    }),
  );

  const cliCacheLayer = Layer.succeed(
    SandboxCliCache.SandboxCliCache,
    SandboxCliCache.SandboxCliCache.of({
      cliCacheMountDir,
      antigravityCacheDir,
      codexCacheDir: path.join(cliCacheMountDir, "codex"),
      ensureAntigravityLinuxBinary: (input) =>
        Effect.sync(() => {
          state.cliCacheCalls.push(input);
          const version = input.targetVersion ?? state.cliVersion;
          state.cliVersion = version;
          return {
            version,
            arch: input.arch,
            executablePath: path.join(antigravityCacheDir, version, "antigravity"),
            currentLinkPath: path.join(antigravityCacheDir, "current"),
            cliCacheMountDir,
            antigravityCacheDir,
            reused: true,
          };
        }),
      ensureCodexLinuxBinary: (input) =>
        Effect.sync(() => ({
          version: input.targetVersion ?? "0.166.0",
          arch: input.arch,
          executablePath: path.join(cliCacheMountDir, "codex", "0.166.0", "bin", "codex"),
          currentLinkPath: path.join(cliCacheMountDir, "codex", "current"),
          cliCacheMountDir,
          codexCacheDir: path.join(cliCacheMountDir, "codex"),
          reused: true,
        })),
    }),
  );

  const relayLinkerLayer = Layer.succeed(
    SandboxRelayLinker.SandboxRelayLinker,
    SandboxRelayLinker.SandboxRelayLinker.of({
      ensureLinked: (
        input,
      ): Effect.Effect<
        SandboxRelayLinker.SandboxRelayLinkResult,
        SandboxRelayLinker.SandboxRelayLinkError
      > =>
        Effect.suspend(
          (): Effect.Effect<
            SandboxRelayLinker.SandboxRelayLinkResult,
            SandboxRelayLinker.SandboxRelayLinkError
          > => {
            state.linkCalls.push(input);
            if (state.failNextTunnel) {
              state.failNextTunnel = false;
              return Effect.fail(
                new SandboxRelayLinker.SandboxRelayLinkError({
                  sandboxId: input.endpoint.sandboxId,
                  reason: "relay-request-failed",
                  detail: "relay link failed",
                }),
              );
            }
            const existing = state.linkedUrls.get(input.endpoint.sandboxId);
            if (existing !== undefined) {
              return Effect.succeed({ publicUrl: existing, alreadyLinked: true });
            }
            const publicUrl = `https://sb-${nextTunnelIndex++}.buding-code.dingdingzi.top:18443`;
            state.linkedUrls.set(input.endpoint.sandboxId, publicUrl);
            return Effect.succeed({ publicUrl, alreadyLinked: false });
          },
        ),
      unlink: (endpoint) =>
        Effect.sync(() => {
          state.unlinkCalls.push(endpoint.sandboxId);
          state.linkedUrls.delete(endpoint.sandboxId);
        }),
    }),
  );

  const adminBridgeLayer = Layer.succeed(
    SandboxAdminBridge.SandboxAdminBridge,
    SandboxAdminBridge.SandboxAdminBridge.of({
      waitForReady: (endpoint) =>
        Effect.sync(() => {
          state.readyCalls.push(endpoint.sandboxId);
          state.bridgeOrder.push("waitForReady");
        }),
      setDisplayName: (endpoint, name) =>
        Effect.sync(() => {
          state.bridgeOrder.push("setDisplayName");
          state.displayNameCalls.push({ sandboxId: endpoint.sandboxId, name });
        }),
      refreshProviders: (endpoint, opts) =>
        Effect.sync(() => {
          state.bridgeOrder.push("refreshProviders");
          state.refreshCalls.push({
            sandboxId: endpoint.sandboxId,
            refreshModels: opts?.refreshModels === true,
          });
        }).pipe(Effect.andThen(state.onRefresh?.(endpoint.sandboxId) ?? Effect.void)),
      logoutAntigravity: (endpoint) =>
        Effect.sync(() => {
          state.logoutCalls.push(endpoint.sandboxId);
        }).pipe(Effect.andThen(state.onLogout?.(endpoint.sandboxId) ?? Effect.void)),
      createCollaboratorPairingCredential: (endpoint, input) =>
        Effect.sync(() => {
          state.pairingCalls.push({ sandboxId: endpoint.sandboxId, ...input });
          const defaultExpiry = DateTime.makeUnsafe("2026-12-26T12:00:00.000Z");
          return {
            id: "link-1",
            credential: "PAIR-CODE-1234",
            ...(input.label !== undefined ? { label: input.label } : {}),
            expiresAt: input.maxSessionExpiresAt ?? defaultExpiry,
            modelPolicy: input.modelPolicy,
            ...(input.maxSessionExpiresAt !== undefined && input.maxSessionExpiresAt !== null
              ? { maxSessionExpiresAt: input.maxSessionExpiresAt }
              : {}),
          };
        }),
      listCollaboratorSessions: (endpoint) =>
        Effect.succeed(state.sessionsBySandbox.get(endpoint.sandboxId) ?? []),
      listActivePairingLinkIds: () => Effect.succeed(["link-1"]),
      revokePairingLink: () => Effect.succeed(true),
      updateCollaboratorModelPolicy: (endpoint, input) =>
        Effect.sync(() => {
          state.policyUpdates.push({ sandboxId: endpoint.sandboxId, ...input });
          return {
            updated: true,
            sessionId: input.sessionId,
            modelPolicy: input.modelPolicy,
          };
        }),
      revokeCollaboratorSession: (endpoint, sessionId) =>
        Effect.sync(() => {
          state.revokedSessions.push({ sandboxId: endpoint.sandboxId, sessionId });
          return true;
        }),
      getUsageSummary: (endpoint) =>
        Effect.fail(
          new SandboxAdminBridge.SandboxAdminBridgeError({
            sandboxId: endpoint.sandboxId,
            operation: "getUsageSummary",
          }),
        ),
      getEnvironmentId: (endpoint) => Effect.succeed(`env-${endpoint.sandboxId}`),
      getCloudLinkState: (endpoint) =>
        Effect.sync(() => {
          const url = state.linkedUrls.get(endpoint.sandboxId);
          return url !== undefined
            ? { linked: true, endpoint: { httpBaseUrl: url } }
            : { linked: false };
        }),
      createCloudLinkProof: () => Effect.succeed("stub-proof"),
      applyCloudRelayConfig: () => Effect.succeed({ linked: true }),
      unlinkCloud: () => Effect.void,
      importConversation: (endpoint, input) =>
        Effect.sync(() => {
          state.importedConversations.push({
            sandboxId: endpoint.sandboxId,
            title: input.title,
            messageCount: input.messages.length,
          });
          return {
            threadId: ThreadId.make("imported-thread-1"),
            projectId: ProjectId.make("project:shared-sessions"),
          };
        }),
    }),
  );

  const netLayer = Layer.succeed(
    NetService.NetService,
    NetService.NetService.of({
      canListenOnHost: () => Effect.succeed(true),
      probeListenOnHost: () => Effect.succeed(true),
      isPortAvailableOnLoopback: () => Effect.succeed(true),
      hasListenerOnHost: () => Effect.succeed(false),
      reserveLoopbackPort: () => Effect.sync(() => nextPort++),
      findAvailablePort: (preferred) => Effect.succeed(preferred),
    }),
  );

  const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
  const depsLayer = Layer.mergeAll(
    serverConfig,
    sqliteLayer,
    Layer.succeed(HostProcess.HomeDirectory, homeDir),
    Layer.succeed(HostProcess.Platform, "darwin"),
    Layer.succeed(HostProcess.Environment, {}),
    AntigravityDriver.AntigravitySyncEvents.layer,
    dockerLayer,
    cliCacheLayer,
    relayLinkerLayer,
    adminBridgeLayer,
    netLayer,
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const repositoryLayer = SandboxInstances.layer.pipe(Layer.provideMerge(depsLayer));
  const fullLayer = SandboxManager.layer.pipe(Layer.provideMerge(repositoryLayer));
  const context = yield* Layer.build(fullLayer);

  yield* migration184.pipe(Effect.provide(context));
  const manager = yield* Effect.service(SandboxManager.SandboxManager).pipe(
    Effect.provide(context),
  );
  const syncEvents = yield* Effect.service(AntigravityDriver.AntigravitySyncEvents).pipe(
    Effect.provide(context),
  );
  const repository = yield* Effect.service(SandboxInstances.SandboxInstanceRepository).pipe(
    Effect.provide(context),
  );

  const sandboxPaths = (sandboxId: string) => {
    const dir = path.join(stateDir, "sandboxes", sandboxId);
    return {
      root: dir,
      adminToken: path.join(dir, "userdata", ".sandbox-admin-token"),
      userdata: path.join(dir, "userdata"),
      workspaces: path.join(dir, "workspaces"),
      toolchains: path.join(dir, "toolchains"),
      settings: path.join(dir, "userdata", "settings.json"),
      token: path.join(
        dir,
        "userdata",
        "home",
        ".gemini",
        "antigravity-acp",
        "antigravity-oauth-token",
      ),
    };
  };

  return {
    fs,
    path,
    homeDir,
    stateDir,
    cliCacheMountDir,
    hostTokenPath,
    state,
    manager,
    syncEvents,
    repository,
    sandboxPaths,
  };
});

describe("SandboxManager", () => {
  it.effect(
    "create allocates a loopback port, copies host token one-way (0600), writes sandbox Antigravity settings, starts container + tunnel, and syncs display name",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });

        const created = yield* harness.manager.create({ name: "Alice Sandbox" });

        expect(created.name).toBe("Alice Sandbox");
        expect(created.status).toBe("running");
        expect(created.authSyncStatus).toBe("synced");
        expect(created.authSyncedAt).not.toBeNull();
        expect(created.cliVersion).toBe("1.6.4");
        expect(created.loopbackPort).toBe(44100);
        expect(created.publicUrl).toBe("https://sb-1.buding-code.dingdingzi.top:18443");

        const paths = harness.sandboxPaths(created.id);
        expect(yield* harness.fs.readFileString(paths.token)).toBe("host-token-v1");
        const tokenStat = yield* harness.fs.stat(paths.token);
        expect(tokenStat.mode & 0o777).toBe(0o600);
        expect(yield* harness.fs.readFileString(harness.hostTokenPath)).toBe("host-token-v1");

        const adminTokenStat = yield* harness.fs.stat(paths.adminToken);
        expect(adminTokenStat.mode & 0o777).toBe(0o600);
        expect((yield* harness.fs.readFileString(paths.adminToken)).length).toBeGreaterThanOrEqual(
          32,
        );

        const settingsJson = yield* harness.fs.readFileString(paths.settings);
        const settings = JSON.parse(settingsJson) as {
          environmentName?: string;
          providerInstances?: {
            antigravity?: {
              driver?: string;
              enabled?: boolean;
              usageAccess?: string;
              config?: { binaryPath?: string; authMethod?: string; enabled?: boolean };
            };
            codex?: {
              driver?: string;
              enabled?: boolean;
              usageAccess?: string;
            };
            claudeAgent?: {
              driver?: string;
              enabled?: boolean;
              usageAccess?: string;
            };
          };
        };
        expect(settings.environmentName).toBe("Alice Sandbox");
        expect(settings.providerInstances?.antigravity?.config?.binaryPath).toBe(
          "/opt/bud-cli/antigravity/current/antigravity",
        );
        expect(settings.providerInstances?.antigravity?.usageAccess).toBe("allowed");
        expect(settings.providerInstances?.codex?.usageAccess).toBe("allowed");
        expect(settings.providerInstances?.claudeAgent?.enabled).toBe(false);
        expect(settings.providerInstances?.claudeAgent?.usageAccess).toBe("denied");

        expect(harness.state.createdSpecs).toHaveLength(1);
        expect(harness.state.createdSpecs[0]!.mounts).toEqual({
          userdataDir: paths.userdata,
          workspacesDir: paths.workspaces,
          toolchainsDir: paths.toolchains,
          cliCacheDir: harness.cliCacheMountDir,
        });
        expect(harness.state.createdSpecs[0]!.env?.T3CODE_SANDBOX_ADMIN_TOKEN_FILE).toBe(
          "/var/lib/bud-sandbox/userdata/.sandbox-admin-token",
        );
        expect(harness.state.createdSpecs[0]!.env?.T3CODE_DEV_AUTH_TOKEN).toBeUndefined();
        expect(harness.state.bridgeOrder.slice(0, 2)).toEqual(["waitForReady", "setDisplayName"]);
        expect(harness.state.linkCalls).toHaveLength(1);
        expect(harness.state.linkCalls[0]?.endpoint.sandboxId).toBe(created.id);
        expect(harness.state.displayNameCalls).toEqual([
          { sandboxId: created.id, name: "Alice Sandbox" },
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("rename updates persisted name, sandbox settings, and admin bridge display name", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
      const created = yield* harness.manager.create({ name: "Initial Name" });

      const renamed = yield* harness.manager.rename({
        sandboxId: created.id,
        name: "Renamed Sandbox",
      });

      expect(renamed.name).toBe("Renamed Sandbox");
      const listed = yield* harness.manager.list();
      expect(listed[0]?.name).toBe("Renamed Sandbox");
      expect(harness.state.displayNameCalls.at(-1)).toEqual({
        sandboxId: created.id,
        name: "Renamed Sandbox",
      });
      const settings = JSON.parse(
        yield* harness.fs.readFileString(harness.sandboxPaths(created.id).settings),
      ) as { environmentName?: string };
      expect(settings.environmentName).toBe("Renamed Sandbox");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "Review Focus #1: host logout while sandbox is stopped deletes copied token immediately; start while logged out does not resurrect auth; re-login syncs fresh token",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
        const stoppedBox = yield* harness.manager.create({ name: "Stopped Box" });
        const runningBox = yield* harness.manager.create({ name: "Running Box" });

        const stoppedPaths = harness.sandboxPaths(stoppedBox.id);
        const runningPaths = harness.sandboxPaths(runningBox.id);
        expect(yield* harness.fs.exists(stoppedPaths.token)).toBe(true);
        expect(yield* harness.fs.exists(runningPaths.token)).toBe(true);

        const afterStop = yield* harness.manager.stop(stoppedBox.id);
        expect(afterStop.status).toBe("stopped");
        expect(afterStop.publicUrl).toBeNull();

        const logoutDone = yield* Deferred.make<void>();
        harness.state.onLogout = (id) =>
          id === runningBox.id
            ? Deferred.succeed(logoutDone, undefined).pipe(Effect.asVoid)
            : Effect.void;

        yield* harness.fs.remove(harness.hostTokenPath, { force: true });
        yield* harness.syncEvents.publish({
          _tag: "SignedOut",
          instanceId: ProviderInstanceId.make("antigravity"),
          profileDirectory: harness.path.join(harness.stateDir, "providers", "antigravity", "p"),
        });
        yield* Deferred.await(logoutDone);

        // Both running and stopped sandboxes lost their copied tokens immediately.
        expect(yield* harness.fs.exists(stoppedPaths.token)).toBe(false);
        expect(yield* harness.fs.exists(runningPaths.token)).toBe(false);
        expect(harness.state.logoutCalls).toEqual([runningBox.id]);

        const listedAfterLogout = yield* harness.manager.list();
        expect(listedAfterLogout.find((entry) => entry.id === stoppedBox.id)?.authSyncStatus).toBe(
          "host-signed-out",
        );
        expect(listedAfterLogout.find((entry) => entry.id === runningBox.id)?.authSyncStatus).toBe(
          "host-signed-out",
        );

        // Starting the stopped sandbox while host remains logged out leaves it unauthenticated.
        harness.state.refreshCalls.length = 0;
        const restarted = yield* harness.manager.start(stoppedBox.id);
        expect(restarted.status).toBe("running");
        expect(restarted.authSyncStatus).toBe("host-signed-out");
        expect(restarted.authSyncedAt).toBeNull();
        expect(yield* harness.fs.exists(stoppedPaths.token)).toBe(false);
        expect(harness.state.refreshCalls).toHaveLength(0);

        // Host re-login pushes the fresh token to all sandboxes and refreshes running ones.
        const refreshDone = yield* Deferred.make<void>();
        let refreshedCount = 0;
        harness.state.onRefresh = () =>
          Effect.suspend(() => {
            refreshedCount += 1;
            return refreshedCount >= 2
              ? Deferred.succeed(refreshDone, undefined).pipe(Effect.asVoid)
              : Effect.void;
          });

        yield* harness.fs.writeFileString(harness.hostTokenPath, "host-token-v2", { mode: 0o600 });
        yield* harness.syncEvents.publish({
          _tag: "SignedIn",
          instanceId: ProviderInstanceId.make("antigravity"),
          tokenPath: harness.hostTokenPath,
          profileDirectory: harness.path.join(harness.stateDir, "providers", "antigravity", "p"),
        });
        yield* Deferred.await(refreshDone);

        expect(yield* harness.fs.readFileString(stoppedPaths.token)).toBe("host-token-v2");
        expect(yield* harness.fs.readFileString(runningPaths.token)).toBe("host-token-v2");
        expect((yield* harness.fs.stat(stoppedPaths.token)).mode & 0o777).toBe(0o600);
        const listedAfterRelogin = yield* harness.manager.list();
        expect(listedAfterRelogin.find((entry) => entry.id === stoppedBox.id)?.authSyncStatus).toBe(
          "synced",
        );
        expect(listedAfterRelogin.find((entry) => entry.id === runningBox.id)?.authSyncStatus).toBe(
          "synced",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "Review Focus #5: list reports status missing when container is deleted externally, and recreate reattaches existing volumes without wiping data",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
        const created = yield* harness.manager.create({ name: "Persistent Sandbox" });
        const paths = harness.sandboxPaths(created.id);

        yield* harness.fs.writeFileString(
          harness.path.join(paths.userdata, "statev2.sqlite"),
          "userdata-sentinel",
        );
        yield* harness.fs.makeDirectory(harness.path.join(paths.workspaces, "my-repo"), {
          recursive: true,
        });
        yield* harness.fs.writeFileString(
          harness.path.join(paths.workspaces, "my-repo", "README.md"),
          "workspace-sentinel",
        );
        yield* harness.fs.writeFileString(
          harness.path.join(paths.toolchains, "mise-marker"),
          "toolchain-sentinel",
        );

        // Simulate manual deletion in OrbStack.
        harness.state.containers.clear();

        const listedMissing = yield* harness.manager.list();
        expect(listedMissing).toHaveLength(1);
        expect(listedMissing[0]?.status).toBe("missing");

        const recreated = yield* harness.manager.recreate(created.id);
        expect(recreated.status).toBe("running");
        expect(harness.state.createdSpecs).toHaveLength(2);
        expect(harness.state.createdSpecs[1]!.mounts).toEqual(
          harness.state.createdSpecs[0]!.mounts,
        );
        expect(
          yield* harness.fs.readFileString(harness.path.join(paths.userdata, "statev2.sqlite")),
        ).toBe("userdata-sentinel");
        expect(
          yield* harness.fs.readFileString(
            harness.path.join(paths.workspaces, "my-repo", "README.md"),
          ),
        ).toBe("workspace-sentinel");
        expect(
          yield* harness.fs.readFileString(harness.path.join(paths.toolchains, "mise-marker")),
        ).toBe("toolchain-sentinel");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "createCollaboratorGrant composes pairingUrl from relay domain, defaults terminal scopes on, supports Never expiry and imported conversation, and bounds expiresInHours",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
        const created = yield* harness.manager.create({
          name: "Collab Box",
          relayAccessToken: "oidc-token-1",
        });

        const grant = yield* harness.manager.createCollaboratorGrant({
          sandboxId: created.id,
          label: "Guest Dev",
          modelPolicy: MODEL_POLICY,
          expiresInHours: 12,
        });

        expect(grant.pairingUrl).toBe(
          "https://sb-1.buding-code.dingdingzi.top:18443/pair#token=PAIR-CODE-1234",
        );
        expect(grant.scopes).toEqual([
          ...AuthCollaboratorClientScopes,
          ...AuthCollaboratorTerminalScopes,
        ]);
        expect(grant.modelPolicy).toEqual(MODEL_POLICY);
        expect(grant.maxSessionExpiresAt).not.toBeNull();
        expect(harness.state.pairingCalls[0]?.scopes).toEqual([
          ...AuthCollaboratorClientScopes,
          ...AuthCollaboratorTerminalScopes,
        ]);

        // Never-expiring grant + imported conversation.
        const neverGrant = yield* harness.manager.createCollaboratorGrant(
          {
            sandboxId: created.id,
            modelPolicy: MODEL_POLICY,
            expiresInHours: null,
            includeTerminal: false,
          },
          {
            importedConversation: {
              sourceEnvironmentId: EnvironmentId.make("host-env-1"),
              sourceThreadId: ThreadId.make("host-thread-1"),
              title: "Architecture Chat",
              messages: [
                {
                  role: "user",
                  text: "Help me design this.",
                  createdAt: "2026-12-25T10:00:00.000Z",
                },
                {
                  role: "assistant",
                  text: "Sure, here is a plan.",
                  createdAt: "2026-12-25T10:00:05.000Z",
                },
              ],
            },
          },
        );
        expect(neverGrant.maxSessionExpiresAt).toBeNull();
        expect(neverGrant.scopes).toEqual(AuthCollaboratorClientScopes);
        expect(neverGrant.importedThreadId).toBe(ThreadId.make("imported-thread-1"));
        expect(harness.state.importedConversations).toEqual([
          { sandboxId: created.id, title: "Architecture Chat", messageCount: 2 },
        ]);

        // Enforce upper bound of 720 hours (30 days).
        const tooLongExit = yield* harness.manager
          .createCollaboratorGrant({
            sandboxId: created.id,
            modelPolicy: MODEL_POLICY,
            expiresInHours: 721,
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(tooLongExit)).toBe(true);
        if (Exit.isFailure(tooLongExit)) {
          const failure = Cause.findErrorOption(tooLongExit.cause);
          expect(failure._tag).toBe("Some");
          if (failure._tag === "Some") {
            expect(isSandboxError(failure.value)).toBe(true);
            expect(failure.value.reason).toBe("invalid_input");
          }
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "handles CLI version updates, workspace resets, deletion, and Docker outage gracefully",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
        const created = yield* harness.manager.create({ name: "Lifecycle Box" });
        const paths = harness.sandboxPaths(created.id);

        yield* harness.fs.writeFileString(harness.path.join(paths.workspaces, "temp.txt"), "wip");
        yield* harness.fs.writeFileString(harness.path.join(paths.userdata, "keep.txt"), "keep");
        yield* harness.fs.writeFileString(harness.path.join(paths.toolchains, "keep-tc"), "tc");

        const refreshDone = yield* Deferred.make<void>();
        harness.state.onRefresh = () =>
          Deferred.succeed(refreshDone, undefined).pipe(Effect.asVoid);
        yield* harness.syncEvents.publish({
          _tag: "CliVersionChanged",
          instanceId: ProviderInstanceId.make("antigravity"),
          version: "1.7.0",
        });
        yield* Deferred.await(refreshDone);
        expect(harness.state.cliCacheCalls.at(-1)?.targetVersion).toBe("1.7.0");
        expect(harness.state.refreshCalls.at(-1)).toEqual({
          sandboxId: created.id,
          refreshModels: true,
        });

        yield* harness.manager.resetWorkspaces(created.id);
        expect(yield* harness.fs.exists(harness.path.join(paths.workspaces, "temp.txt"))).toBe(
          false,
        );
        expect(
          yield* harness.fs.readFileString(harness.path.join(paths.userdata, "keep.txt")),
        ).toBe("keep");
        expect(
          yield* harness.fs.readFileString(harness.path.join(paths.toolchains, "keep-tc")),
        ).toBe("tc");

        // Collaborator session update & revoke delegation.
        const sessionId = AuthSessionId.make("sess-1");
        yield* harness.manager.updateCollaboratorModelPolicy({
          sandboxId: created.id,
          sessionId,
          modelPolicy: MODEL_POLICY,
        });
        yield* harness.manager.revokeCollaboratorSession({ sandboxId: created.id, sessionId });
        expect(harness.state.policyUpdates).toEqual([
          { sandboxId: created.id, sessionId, modelPolicy: MODEL_POLICY },
        ]);
        expect(harness.state.revokedSessions).toEqual([{ sandboxId: created.id, sessionId }]);

        // Docker outage does not throw from health() or list() or reconcileOnStartup().
        harness.state.dockerHealth = { available: false, reason: "daemon-unavailable" };
        const health = yield* harness.manager.health();
        expect(health.available).toBe(false);
        yield* harness.manager.reconcileOnStartup();
        expect(yield* harness.manager.list()).toHaveLength(1);

        const deleted = yield* harness.manager.delete(created.id);
        expect(deleted).toEqual({ sandboxId: created.id, deleted: true });
        expect(yield* harness.fs.exists(paths.root)).toBe(false);
        expect(yield* harness.manager.list()).toHaveLength(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reconcileOnStartup preserves running status and tunnelUrl on transient inspect error and does not revert explicit SignedOut",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
        const created = yield* harness.manager.create({ name: "Transient Inspect Box" });
        expect(created.status).toBe("running");
        expect(created.tunnelUrl).toBe("https://sb-1.buding-code.dingdingzi.top:18443");

        // Simulate an explicit SignedOut while the host token file has not yet disappeared.
        yield* harness.manager.handleHostSyncEvent({
          _tag: "SignedOut",
          instanceId: ProviderInstanceId.make("antigravity"),
          profileDirectory: harness.path.join(harness.stateDir, "providers", "antigravity", "p"),
        });

        harness.state.inspectError = new DockerCliAdapter.DockerCliError({
          operation: "inspect-containers",
          category: "timeout",
        });

        yield* harness.manager.reconcileOnStartup();

        const after = yield* harness.repository.getById(created.id);
        expect(after._tag).toBe("Some");
        if (after._tag === "Some") {
          expect(after.value.status).toBe("running");
          expect(after.value.tunnelUrl).toBe("https://sb-1.buding-code.dingdingzi.top:18443");
          expect(after.value.authSyncStatus).toBe("host-signed-out");
        }
        expect(yield* harness.fs.exists(harness.sandboxPaths(created.id).token)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("syncAllSignedIn skips a sandbox deleted concurrently before lock acquisition", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
      const doomed = yield* harness.manager.create({ name: "Doomed Box" });
      const survivor = yield* harness.manager.create({ name: "Survivor Box" });
      const doomedPaths = harness.sandboxPaths(doomed.id);
      const survivorPaths = harness.sandboxPaths(survivor.id);

      let deletedDuringSync = false;
      harness.state.onInspectContainers = () =>
        Effect.gen(function* () {
          if (deletedDuringSync) return;
          deletedDuringSync = true;
          yield* harness.repository.deleteById(doomed.id);
          yield* harness.fs.remove(doomedPaths.root, { recursive: true, force: true });
        }).pipe(Effect.orDie);

      yield* harness.fs.writeFileString(harness.hostTokenPath, "host-token-fresh", { mode: 0o600 });
      yield* harness.manager.handleHostSyncEvent({
        _tag: "SignedIn",
        instanceId: ProviderInstanceId.make("antigravity"),
        tokenPath: harness.hostTokenPath,
        profileDirectory: harness.path.join(harness.stateDir, "providers", "antigravity", "p"),
      });

      expect(yield* harness.fs.exists(doomedPaths.root)).toBe(false);
      expect(yield* harness.fs.exists(doomedPaths.token)).toBe(false);
      expect(yield* harness.fs.readFileString(survivorPaths.token)).toBe("host-token-fresh");
      expect((yield* harness.repository.getById(doomed.id))._tag).toBe("None");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "start and recreate persist running status with null tunnelUrl if relay link fails, and createCollaboratorGrant rejects stopped sandboxes",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ initialHostToken: "host-token-v1" });
        const created = yield* harness.manager.create({ name: "Tunnel Flap Box" });
        yield* harness.manager.stop(created.id);

        harness.state.failNextTunnel = true;
        const startExit = yield* harness.manager.start(created.id).pipe(Effect.exit);
        expect(Exit.isFailure(startExit)).toBe(true);
        const afterStartFail = yield* harness.repository.getById(created.id);
        expect(afterStartFail._tag).toBe("Some");
        if (afterStartFail._tag === "Some") {
          expect(afterStartFail.value.status).toBe("running");
          expect(afterStartFail.value.tunnelUrl).toBeNull();
        }

        harness.state.failNextTunnel = true;
        const recreateExit = yield* harness.manager.recreate(created.id).pipe(Effect.exit);
        expect(Exit.isFailure(recreateExit)).toBe(true);
        const afterRecreateFail = yield* harness.repository.getById(created.id);
        expect(afterRecreateFail._tag).toBe("Some");
        if (afterRecreateFail._tag === "Some") {
          expect(afterRecreateFail.value.status).toBe("running");
          expect(afterRecreateFail.value.tunnelUrl).toBeNull();
        }

        // Wait-for-ready runs before display name & provider refresh on start.
        harness.state.bridgeOrder.length = 0;
        yield* harness.manager.start(created.id);
        expect(harness.state.bridgeOrder).toEqual([
          "waitForReady",
          "setDisplayName",
          "refreshProviders",
        ]);

        const stoppedBox = yield* harness.manager.create({
          name: "Stopped Box",
        });
        yield* harness.manager.stop(stoppedBox.id);
        const stoppedGrantExit = yield* harness.manager
          .createCollaboratorGrant({
            sandboxId: stoppedBox.id,
            modelPolicy: MODEL_POLICY,
          })
          .pipe(Effect.exit);
        expect(Exit.isFailure(stoppedGrantExit)).toBe(true);
        if (Exit.isFailure(stoppedGrantExit)) {
          const failure = Cause.findErrorOption(stoppedGrantExit.cause);
          expect(failure._tag).toBe("Some");
          if (failure._tag === "Some") {
            expect(isSandboxError(failure.value)).toBe(true);
            expect(failure.value.reason).toBe("container_operation_failed");
          }
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
