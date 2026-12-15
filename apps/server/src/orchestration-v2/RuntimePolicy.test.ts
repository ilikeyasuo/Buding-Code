import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { botProcessScope } from "../openbot/BotProcessScope.ts";
import { OpenBotChannels } from "../openbot/OpenBotChannels.ts";
import { channelsAt, designBot, openChannel } from "../openbot/OpenBotChannels.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [antigravityInstanceId, ["approval-required", "auto-accept-edits", "full-access"]],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    driverKind: ProviderDriverKind.make(instanceId),
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

const noWorkspace = { folders: [], extraRoots: [] };
const trackedWorkspace = {
  folders: [
    { name: "api", path: "/project-root/api", isGitRepository: true },
    { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
  ],
  extraRoots: ["/elsewhere/docs"],
};

const layerWorkspaceFoldersTest = Layer.mock(WorkspaceFolders.WorkspaceFolders)({
  forThread: (input) =>
    Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace),
});

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  layerWorkspaceFolders: Layer.Layer<WorkspaceFolders.WorkspaceFolders> = layerWorkspaceFoldersTest,
  workspaceRoot = "/project-root",
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest({}, policy)),
    Layer.provide(layerWorkspaceFolders),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () =>
          Effect.succeedSome({
            projectId,
            title: "Project",
            workspaceRoot,
            defaultModelSelection: null,
            defaultThreadEnvMode: null,
            hasCustomTitle: false,
            autoPull: false,
            faviconPath: null,
            projectIcon: null,
            scripts: [],
            trackedFolders: [],
            pinnedAt: null,
            archivedAt: null,
            createdAt: "2026-06-21T00:00:00.000Z",
            updatedAt: "2026-06-21T00:00:00.000Z",
            deletedAt: null,
          }),
      }),
    ),
  );

const layerTest = layerWithPolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);
const folderPolicy = (trackedPath: string, workspaceRoot = "/project-root") =>
  layerWithPolicy(
    undefined,
    WorkspaceFolders.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerTaskFolderStore,
          Layer.mock(GitVcsDriver.GitVcsDriver)({}),
          Layer.mock(ProjectStore.ProjectStoreV2)({
            get: () =>
              Effect.succeedSome({
                projectId,
                workspaceRoot,
                trackedFolders: [{ name: "api", path: trackedPath }],
              } as never),
          }),
        ),
      ),
      Layer.provide(NodeServices.layer),
      Layer.orDie,
    ),
    workspaceRoot,
  ).pipe(Layer.provideMerge(layerTaskFolderStore));

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );
});

it.effect("bot turns use current channel grants even when project tracking is stale", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const state = yield* fs.makeTempDirectoryScoped();
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const workspacePath = `${state}/userdata/bots/${designBot.id}`;
    const stale = `${root}/old`;
    const shared = `${root}/shared`;
    yield* fs.makeDirectory(stale);
    yield* fs.makeDirectory(shared);
    yield* Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const { bots, service, folders } = yield* OpenBotChannels;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const roots = policy
        .resolve({ thread, modelSelection })
        .pipe(Effect.map((resolved) => resolved.workspace?.extraRoots));
      assert.deepEqual(yield* roots, [stale]);
      yield* openChannel("one", { quiet: true });
      yield* openChannel("two", { quiet: true });
      bots.upsert({ ...designBot, projectId });
      yield* service.setFolders("one", [shared]);
      yield* service.setFolders("two", [shared]);
      assert.deepEqual(yield* roots, [shared]);
      yield* service.setFolders("one", []);
      assert.deepEqual(yield* roots, [shared]);
      yield* service.setFolders("two", []);
      assert.isUndefined(yield* roots);
      yield* service.setFolders("two", [shared]);
      bots.remove(designBot.id, "2026-01-01T00:00:00Z");
      assert.isUndefined(yield* roots);
      bots.restore(designBot.id);
      assert.deepEqual(yield* roots, [shared]);
      yield* fs.makeDirectory(workspacePath, { recursive: true });
      const restricted = { ...designBot, projectId, access: "workspace" as const, workspacePath };
      bots.upsert(restricted);
      const resolved = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(resolved.sandboxPolicy, { type: "workspaceWrite", networkAccess: true });
      assert.deepEqual(resolved.workspace?.writeExclusions, []);
      assert.deepEqual(resolved.workspace?.extraRoots, [shared, folders.sharedRoot]);
      bots.upsert({ ...restricted, excludedFolders: [`${shared}/private`] });
      const claude = yield* policy.resolve({
        thread,
        modelSelection: { ...modelSelection, instanceId: ProviderInstanceId.make("claudeAgent") },
      });
      assert.deepEqual(claude.workspace?.writeExclusions, [`${shared}/private`]);
      const pi = policy.resolve({
        thread,
        modelSelection: { ...modelSelection, instanceId: ProviderInstanceId.make("pi") },
      });
      if ((yield* HostProcess.Platform) == "darwin") {
        const scoped = botProcessScope(yield* AgentScope, "pi", yield* pi);
        assert.isDefined(scoped);
        const target = yield* scoped.wrap({ command: "/bin/echo", args: ["ok"], name: "pi" });
        assert.equal(target.command, "/usr/bin/sandbox-exec");
        assert.isTrue(target.args[1]?.includes(shared + "/private"));
        assert.deepEqual(target.args.slice(-2), ["/bin/echo", "ok"]);
      } else {
        assert.equal((yield* Effect.flip(pi))._tag, "RuntimePolicyResolveError");
      }
      const mismatch = yield* policy
        .resolve({ thread: { ...thread, worktreePath: stale }, modelSelection })
        .pipe(Effect.flip);
      assert.equal(mismatch._tag, "RuntimePolicyResolveError");
      bots.upsert({ ...designBot, projectId });
      yield* fs.rename(shared, `${root}/moved`);
      yield* fs.symlink(stale, shared);
      assert.isUndefined(yield* roots);
    }).pipe(
      Effect.provide(
        folderPolicy(stale, workspacePath).pipe(Layer.provideMerge(channelsAt(state))),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.layer(folderPolicy("/tracked/api"))("RuntimePolicyV2 in a task folder", (it) => {
  it.effect("reaches the task folder's worktrees, never the checkouts they were made from", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const worktreePath = "/worktrees/task/project-root";
      yield* taskFolders.put({
        root: "/worktrees/task",
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: "/worktrees/task/tracked/api",
            name: "api",
          },
        ],
      });

      const { workspace } = yield* policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      assert.deepEqual(
        { folders: workspace?.folders.map((folder) => folder.path), roots: workspace?.extraRoots },
        { folders: ["/worktrees/task/tracked/api"], roots: ["/worktrees/task/tracked/api"] },
      );
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits threads to Auto-accept edits. Switch this thread's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );
});
