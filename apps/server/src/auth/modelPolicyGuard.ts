import {
  authScopeRequiredResponse,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  type AuthEnvironmentScope,
  type AuthModelPolicy,
} from "@t3tools/contracts/auth";
import type {
  AuthSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { FilesystemBrowseInput } from "@t3tools/contracts/filesystem";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts/server";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { isExplicitRelativePath, isWindowsAbsolutePath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import type { SessionCredentialChange } from "./SessionStore.ts";

/** Caller's live collaborator model allowlist; `null` means unrestricted. */
export const CallerModelPolicy = Context.Reference<AuthModelPolicy | null>(
  "t3/auth/CallerModelPolicy",
  { defaultValue: () => null },
);

const allowedModelSlugsForProvider = (
  provider: Pick<ServerProvider, "driver" | "instanceId">,
  policy: AuthModelPolicy,
): ReadonlySet<string> => {
  const allowed = new Set<string>();
  for (const entry of policy.allowedModels) {
    if (entry.providerKind !== provider.driver) continue;
    if (entry.instanceId !== undefined && entry.instanceId !== provider.instanceId) continue;
    for (const model of entry.models) {
      allowed.add(model);
    }
  }
  return allowed;
};

export function filterProvidersForModelPolicy(
  providers: ReadonlyArray<ServerProvider>,
  policy: AuthModelPolicy | null,
): ReadonlyArray<ServerProvider> {
  if (policy === null) return providers;
  const filtered: Array<ServerProvider> = [];
  for (const provider of providers) {
    const allowedSlugs = allowedModelSlugsForProvider(provider, policy);
    if (allowedSlugs.size === 0) continue;
    const models = provider.models.filter((model) => allowedSlugs.has(model.slug));
    const workspaceSnapshots = provider.workspaceSnapshots?.map((snapshot) =>
      snapshot.models === undefined
        ? snapshot
        : {
            ...snapshot,
            models: snapshot.models.filter((model) => allowedSlugs.has(model.slug)),
          },
    );
    const hasAllowedSnapshotModels =
      workspaceSnapshots?.some((snapshot) => (snapshot.models?.length ?? 0) > 0) ?? false;
    if (models.length === 0 && !hasAllowedSnapshotModels) continue;
    const updateRequiredModels = provider.updateRequiredModels?.filter((model) =>
      allowedSlugs.has(model.slug),
    );
    const allowedSubProviders = new Set(
      models.flatMap((model) => (model.subProvider === undefined ? [] : [model.subProvider])),
    );
    const subProviders =
      provider.subProviders === undefined
        ? undefined
        : provider.subProviders.filter((subProvider) => allowedSubProviders.has(subProvider.name));
    filtered.push({
      ...provider,
      models,
      ...(workspaceSnapshots === undefined ? {} : { workspaceSnapshots }),
      ...(updateRequiredModels === undefined ? {} : { updateRequiredModels }),
      ...(subProviders === undefined ? {} : { subProviders }),
    });
  }
  return filtered;
}

export function isModelSelectionAllowed(
  selection: Pick<ModelSelection, "instanceId" | "model">,
  providers: ReadonlyArray<Pick<ServerProvider, "driver" | "instanceId">>,
  policy: AuthModelPolicy | null,
): boolean {
  if (policy === null) return true;
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (provider === undefined) return false;
  return allowedModelSlugsForProvider(provider, policy).has(selection.model);
}

const LIGHTEST_MODEL_PATTERN = /(?:flash[-_ ]?lite|\blite\b|\bmini\b|\bnano\b|\bhaiku\b)/i;
const LIGHT_MODEL_PATTERN = /(?:\bflash\b|\bfast\b|\bsmall\b|\blow\b)/i;

const modelWeightTier = (model: Pick<ServerProviderModel, "slug" | "name">): number => {
  const text = `${model.slug} ${model.name}`;
  if (LIGHTEST_MODEL_PATTERN.test(text)) return 0;
  if (LIGHT_MODEL_PATTERN.test(text)) return 1;
  return 2;
};

export function resolveFallbackTextGenerationModel(
  providers: ReadonlyArray<ServerProvider>,
  policy: AuthModelPolicy,
): ModelSelection | null {
  const allowedProviders = filterProvidersForModelPolicy(providers, policy);
  let best: {
    readonly tier: number;
    readonly selection: ModelSelection;
  } | null = null;
  for (const provider of allowedProviders) {
    if (
      !provider.enabled ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.status === "error" ||
      !isProviderAvailable(provider) ||
      !isProviderTextGenerationCapable(provider)
    ) {
      continue;
    }
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      const tier = modelWeightTier(model);
      if (best === null || tier < best.tier) {
        best = {
          tier,
          selection: {
            instanceId: provider.instanceId,
            model: model.slug,
          },
        };
      }
    }
  }
  return best?.selection ?? null;
}

export const modelPolicyDeniedError = (selection: Pick<ModelSelection, "instanceId" | "model">) =>
  new EnvironmentAuthorizationError({
    message: `Model '${selection.model}' on provider '${selection.instanceId}' is not permitted by this session's model policy.`,
    ...authScopeRequiredResponse(AuthProvidersManageScope),
  });

export const assertModelSelectionAllowed = (
  selection: Pick<ModelSelection, "instanceId" | "model">,
  providers: ReadonlyArray<Pick<ServerProvider, "driver" | "instanceId">>,
  policy: AuthModelPolicy | null,
): Effect.Effect<void, EnvironmentAuthorizationError> =>
  isModelSelectionAllowed(selection, providers, policy)
    ? Effect.void
    : Effect.fail(modelPolicyDeniedError(selection));

export const withSessionModelPolicy = <T extends { readonly modelPolicy?: AuthModelPolicy }>(
  session: T,
  modelPolicy: AuthModelPolicy | null,
): T => {
  const { modelPolicy: _previousPolicy, ...rest } = session;
  return (modelPolicy === null ? rest : { ...rest, modelPolicy }) as T;
};

export const assertCommandModelPolicy = Effect.fn("modelPolicyGuard.assertCommandModelPolicy")(
  function* <E = never>(options: {
    readonly command: OrchestrationV2Command;
    readonly providers: ReadonlyArray<Pick<ServerProvider, "driver" | "instanceId">>;
    readonly policy: AuthModelPolicy | null;
    readonly getThreadModelSelection: (
      threadId: ThreadId,
    ) => Effect.Effect<ModelSelection | undefined, E>;
    readonly getRunModelSelection: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<ModelSelection | undefined, E>;
    readonly getQueuedRunModelSelections: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ModelSelection>, E>;
    readonly isMessageModeRuntimeRequest: (
      threadId: ThreadId,
      requestId: RuntimeRequestId,
    ) => Effect.Effect<boolean, E>;
  }): Effect.fn.Return<void, EnvironmentAuthorizationError | E> {
    const {
      command,
      providers,
      policy,
      getThreadModelSelection,
      getRunModelSelection,
      getQueuedRunModelSelections,
      isMessageModeRuntimeRequest,
    } = options;
    if (policy === null) return;
    const assertThreadAndQueueAllowed = Effect.fnUntraced(function* (threadId: ThreadId) {
      const queuedSelections = yield* getQueuedRunModelSelections(threadId);
      for (const queuedSelection of queuedSelections) {
        yield* assertModelSelectionAllowed(queuedSelection, providers, policy);
      }
      const threadSelection = yield* getThreadModelSelection(threadId);
      if (threadSelection !== undefined) {
        yield* assertModelSelectionAllowed(threadSelection, providers, policy);
      }
    });
    let selection: ModelSelection | undefined;
    switch (command.type) {
      case "thread.create":
      case "thread.model-selection.set":
      case "provider.switch":
      case "delegated_task.request":
        selection = command.modelSelection;
        break;
      case "message.dispatch":
        if (command.modelSelection !== undefined) {
          selection = command.modelSelection;
        } else {
          yield* assertThreadAndQueueAllowed(command.threadId);
          return;
        }
        break;
      case "queue.resume":
        yield* assertThreadAndQueueAllowed(command.threadId);
        return;
      case "queued-run.edit":
        selection =
          command.modelSelection ??
          (yield* getRunModelSelection(command.threadId, command.runId)) ??
          (yield* getThreadModelSelection(command.threadId));
        break;
      case "queued-message.promote-to-steer":
        selection =
          (yield* getRunModelSelection(command.threadId, command.queuedRunId)) ??
          (yield* getThreadModelSelection(command.threadId));
        break;
      case "queued-run.start":
      case "prepared-run.release":
      case "prepared-run.retry":
        selection =
          (yield* getRunModelSelection(command.threadId, command.runId)) ??
          (yield* getThreadModelSelection(command.threadId));
        break;
      case "runtime-request.respond":
        if (command.decision === "decline" || command.decision === "cancel") {
          return;
        }
        if (yield* isMessageModeRuntimeRequest(command.threadId, command.requestId)) {
          if (command.modelSelection !== undefined) {
            yield* assertModelSelectionAllowed(command.modelSelection, providers, policy);
          }
          yield* assertThreadAndQueueAllowed(command.threadId);
          return;
        }
        selection = command.modelSelection;
        break;
      case "thread.fork":
        selection = yield* getThreadModelSelection(command.sourceThreadId);
        break;
      case "thread.metadata.update":
        if (command.continuation !== undefined) {
          selection = yield* getThreadModelSelection(command.threadId);
        }
        break;
      default:
        return;
    }
    if (selection === undefined) return;
    yield* assertModelSelectionAllowed(selection, providers, policy);
  },
);

export const subscribeSessionPolicyChanges = Effect.fn(
  "modelPolicyGuard.subscribeSessionPolicyChanges",
)(function* (
  sessionChanges: Stream.Stream<SessionCredentialChange>,
  sessionId: AuthSessionId,
): Effect.fn.Return<Queue.Queue<AuthModelPolicy | null>, never, Scope.Scope> {
  const policyQueue = yield* Queue.unbounded<AuthModelPolicy | null>();
  yield* Effect.forkScoped(
    Stream.runForEach(sessionChanges, (change) =>
      change.type === "sessionPolicyUpdated" && change.sessionId === sessionId
        ? Queue.offer(policyQueue, change.modelPolicy)
        : Effect.void,
    ),
    { startImmediately: true },
  );
  return policyQueue;
});

export const makePolicyFilteredProvidersStream = Effect.fn(
  "modelPolicyGuard.makePolicyFilteredProvidersStream",
)(function* <E, R>(
  options: {
    readonly rawProviders: Stream.Stream<ReadonlyArray<ServerProvider>, E, R>;
    readonly initialPolicy: AuthModelPolicy | null;
  } & (
    | { readonly policyQueue: Queue.Queue<AuthModelPolicy | null> }
    | {
        readonly sessionChanges: Stream.Stream<SessionCredentialChange>;
        readonly sessionId: AuthSessionId;
      }
  ),
): Effect.fn.Return<Stream.Stream<ReadonlyArray<ServerProvider>, E, R>, never, Scope.Scope> {
  const policyQueue =
    "policyQueue" in options
      ? options.policyQueue
      : yield* subscribeSessionPolicyChanges(options.sessionChanges, options.sessionId);
  const policyStream = Stream.concat(
    Stream.succeed(options.initialPolicy),
    Stream.fromQueue(policyQueue),
  );
  return Stream.zipLatestWith(options.rawProviders, policyStream, (providers, policy) =>
    filterProvidersForModelPolicy(providers, policy),
  );
});

const resolveDeepestRealPath = Effect.fnUntraced(function* (
  candidate: string,
  path: Path.Path,
  fileSystem: FileSystem.FileSystem,
) {
  const resolved = path.resolve(candidate);
  let current = resolved;
  const missingSuffix: Array<string> = [];
  while (true) {
    const real = yield* fileSystem.realPath(current).pipe(Effect.option);
    if (real._tag === "Some") {
      return missingSuffix.length === 0
        ? real.value
        : path.resolve(real.value, ...missingSuffix.toReversed());
    }
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    missingSuffix.push(path.basename(current));
    current = parent;
  }
});

export const assertSandboxFilesystemBrowseAllowed = Effect.fn(
  "modelPolicyGuard.assertSandboxFilesystemBrowseAllowed",
)(function* (options: {
  readonly input: FilesystemBrowseInput;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly sandboxRoot: string | undefined;
  readonly homeDirectory: string;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
}): Effect.fn.Return<FilesystemBrowseInput, EnvironmentAuthorizationError> {
  const { input, scopes, sandboxRoot, homeDirectory, path, fileSystem } = options;
  const trimmedRoot = sandboxRoot?.trim();
  if (!trimmedRoot || scopes.includes(AuthSettingsWriteScope)) {
    return input;
  }
  const deny = (message: string) =>
    Effect.fail(
      new EnvironmentAuthorizationError({
        message,
        ...authScopeRequiredResponse(AuthSettingsWriteScope),
      }),
    );

  if (path.sep === "/" && isWindowsAbsolutePath(input.partialPath)) {
    return yield* deny(`Collaborator filesystem browsing is restricted to ${trimmedRoot}.`);
  }

  const resolvedRoot = path.resolve(trimmedRoot);
  const realRoot = yield* resolveDeepestRealPath(resolvedRoot, path, fileSystem);
  const isRelative = isExplicitRelativePath(input.partialPath);

  if (input.cwd !== undefined) {
    const resolvedCwd = path.resolve(expandHomePath(input.cwd, homeDirectory));
    const realCwd = yield* resolveDeepestRealPath(resolvedCwd, path, fileSystem);
    if (!isWithinRoot(path, realCwd, realRoot)) {
      return yield* deny(`Collaborator filesystem browsing is restricted to ${resolvedRoot}.`);
    }
  }

  const resolvedTarget = isRelative
    ? path.resolve(
        input.cwd !== undefined ? expandHomePath(input.cwd, homeDirectory) : resolvedRoot,
        input.partialPath,
      )
    : path.resolve(expandHomePath(input.partialPath, homeDirectory));
  const endsWithSeparator = /[\\/]$/.test(input.partialPath) || input.partialPath === "~";
  const realTarget = yield* resolveDeepestRealPath(resolvedTarget, path, fileSystem);
  if (!isWithinRoot(path, realTarget, realRoot)) {
    return yield* deny(`Collaborator filesystem browsing is restricted to ${resolvedRoot}.`);
  }

  // Without a trailing separator, WorkspaceEntries.browse reads dirname(target), which would list the root's parent.
  if (realTarget === realRoot && !endsWithSeparator) {
    const clampedPartialPath = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    return {
      ...input,
      partialPath: clampedPartialPath,
      cwd: resolvedRoot,
      includeVolumes: false,
    };
  }

  const parentPath = endsWithSeparator ? resolvedTarget : path.dirname(resolvedTarget);
  const realParent = yield* resolveDeepestRealPath(parentPath, path, fileSystem);
  if (!isWithinRoot(path, realParent, realRoot)) {
    return yield* deny(`Collaborator filesystem browsing is restricted to ${resolvedRoot}.`);
  }

  return {
    ...input,
    partialPath: isRelative && input.cwd === undefined ? resolvedTarget : input.partialPath,
    includeVolumes: false,
  };
});
