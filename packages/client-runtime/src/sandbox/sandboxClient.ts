import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  type SessionGrantInput,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";

/**
 * Restricted collaborator environment: grants orchestration read/operate access
 * while withholding host settings and provider-management authority.
 */
export function isSharedRestrictedEnvironment(
  scopes: ReadonlyArray<AuthEnvironmentScope> | null | undefined,
): boolean {
  if (!scopes || scopes.length === 0) return false;
  const hasOrchestration =
    scopes.includes(AuthOrchestrationReadScope) || scopes.includes(AuthOrchestrationOperateScope);
  if (!hasOrchestration) return false;
  return !scopes.includes(AuthSettingsWriteScope) && !scopes.includes(AuthProvidersManageScope);
}

export function isSharedRestrictedSession(session: SessionGrantInput | null | undefined): boolean {
  if (!session || !session.authenticated) return false;
  const hasOrchestration =
    sessionGrantsScope(session, AuthOrchestrationReadScope) ||
    sessionGrantsScope(session, AuthOrchestrationOperateScope);
  if (!hasOrchestration) return false;
  return (
    !sessionGrantsScope(session, AuthSettingsWriteScope) &&
    !sessionGrantsScope(session, AuthProvidersManageScope)
  );
}

export interface ModelCandidate {
  readonly slug: string;
  readonly name?: string | undefined;
}

export interface ProviderModelCatalogEntry {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName?: string | undefined;
  readonly enabled: boolean;
  readonly models: ReadonlyArray<ModelCandidate>;
}

export interface ModelSelectionRef {
  readonly instanceId: string;
  readonly model: string;
}

export interface AllowedFallbackModel {
  readonly instanceId: string;
  readonly model: string;
  readonly label: string;
  readonly providerLabel: string;
}

export type MissingModelResolution =
  | { readonly isMissing: false }
  | { readonly isMissing: true; readonly fallback: AllowedFallbackModel | null };

export function findFirstAllowedFallbackModel(input: {
  readonly currentSelection: ModelSelectionRef | null | undefined;
  readonly providers: ReadonlyArray<ProviderModelCatalogEntry>;
}): MissingModelResolution {
  const { currentSelection, providers } = input;
  if (!currentSelection) return { isMissing: false };

  const currentProvider = providers.find(
    (provider) => provider.instanceId === currentSelection.instanceId,
  );
  if (
    currentProvider &&
    currentProvider.models.some((model) => model.slug === currentSelection.model)
  ) {
    return { isMissing: false };
  }

  const pickFrom = (
    provider: ProviderModelCatalogEntry | undefined,
  ): AllowedFallbackModel | null => {
    if (!provider || !provider.enabled || provider.models.length === 0) return null;
    const model = provider.models[0]!;
    return {
      instanceId: provider.instanceId,
      model: model.slug,
      label: model.name ?? model.slug,
      providerLabel: provider.displayName ?? provider.driver,
    };
  };

  const sameProviderFallback = pickFrom(currentProvider);
  if (sameProviderFallback) return { isMissing: true, fallback: sameProviderFallback };

  for (const provider of providers) {
    const candidate = pickFrom(provider);
    if (candidate) return { isMissing: true, fallback: candidate };
  }

  return { isMissing: true, fallback: null };
}

export function createSandboxEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    health: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sandbox:health",
      tag: WS_METHODS.sandboxHealth,
      staleTimeMs: 0,
    }),
    checkHealth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:check-health",
      tag: WS_METHODS.sandboxHealth,
    }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sandbox:list",
      tag: WS_METHODS.sandboxList,
      staleTimeMs: 0,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:create",
      tag: WS_METHODS.sandboxCreate,
    }),
    rename: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:rename",
      tag: WS_METHODS.sandboxRename,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:start",
      tag: WS_METHODS.sandboxStart,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:stop",
      tag: WS_METHODS.sandboxStop,
    }),
    restart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:restart",
      tag: WS_METHODS.sandboxRestart,
    }),
    recreate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:recreate",
      tag: WS_METHODS.sandboxRecreate,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:delete",
      tag: WS_METHODS.sandboxDelete,
    }),
    resetWorkspaces: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:reset-workspaces",
      tag: WS_METHODS.sandboxResetWorkspaces,
    }),
    syncNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:sync-now",
      tag: WS_METHODS.sandboxSyncNow,
    }),
    createCollaboratorGrant: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:create-collaborator-grant",
      tag: WS_METHODS.sandboxCreateCollaboratorGrant,
    }),
    listCollaboratorSessions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:sandbox:list-collaborator-sessions",
      tag: WS_METHODS.sandboxListCollaboratorSessions,
      staleTimeMs: 0,
    }),
    updateCollaboratorModelPolicy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:update-collaborator-model-policy",
      tag: WS_METHODS.sandboxUpdateCollaboratorModelPolicy,
    }),
    revokeCollaboratorSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:revoke-collaborator-session",
      tag: WS_METHODS.sandboxRevokeCollaboratorSession,
    }),
    projectGitConfigGet: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:git:project-config-get",
      tag: WS_METHODS.projectGitConfigGet,
      staleTimeMs: 0,
    }),
    getProjectGitConfig: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:git:project-config-get-command",
      tag: WS_METHODS.projectGitConfigGet,
    }),
    projectGitConfigSet: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:git:project-config-set",
      tag: WS_METHODS.projectGitConfigSet,
    }),
    authSessionUpdateModelPolicy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:auth:session-update-model-policy",
      tag: WS_METHODS.authSessionUpdateModelPolicy,
    }),
  };
}
