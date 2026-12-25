import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  type AuthModelAllowlistEntry,
  type AuthModelPolicy,
  type SessionGrantInput,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { ModelCapabilities, ModelCapabilityProfiles } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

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

const SANDBOX_SUPPORTED_DRIVERS = new Set<string>(["antigravity", "codex"]);

export interface SandboxModelOption {
  readonly key: string;
  readonly providerKind: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly providerDisplayName: string;
  readonly providerAccentColor?: string | undefined;
  readonly slug: string;
  readonly label: string;
  readonly subProvider?: string | undefined;
  readonly badge?: "new" | undefined;
  readonly group: string | null;
  readonly isDefault?: boolean | undefined;
  readonly supportsReasoningEffort?: boolean | undefined;
}

export interface SandboxModelGroup {
  readonly instanceId: ProviderInstanceId;
  readonly providerKind: ProviderDriverKind;
  readonly name: string;
  readonly accentColor?: string | undefined;
  readonly options: ReadonlyArray<SandboxModelOption>;
}

export interface SandboxModelProviderInput {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly displayName?: string | undefined;
  readonly accentColor?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly status?: string | undefined;
  readonly auth?: { readonly status?: string | undefined } | undefined;
  readonly modelCapabilityProfiles?: ModelCapabilityProfiles | undefined;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly subProvider?: string | undefined;
    readonly badge?: "new" | undefined;
    readonly isDefault?: boolean | undefined;
    readonly capabilities?: ModelCapabilities | null | undefined;
  }>;
}

function defaultProviderDisplayName(provider: SandboxModelProviderInput): string {
  const trimmed = provider.displayName?.trim();
  if (trimmed) return trimmed;
  if (provider.driver === "antigravity") return "Antigravity";
  if (provider.driver === "codex") return "Codex";
  return provider.driver;
}

function modelSupportsReasoningEffort(
  model: SandboxModelProviderInput["models"][number],
  profiles: ModelCapabilityProfiles | undefined,
): boolean {
  const capabilities = model.capabilities;
  if (!capabilities) return false;
  const descriptors =
    capabilities.optionDescriptors ??
    (capabilities.optionProfileId ? profiles?.[capabilities.optionProfileId] : undefined);
  if (!descriptors) return false;
  return descriptors.some(
    (descriptor) =>
      descriptor.type === "select" &&
      descriptor.role === "reasoning" &&
      descriptor.options.length > 0,
  );
}

function isSandboxEligibleProvider(provider: SandboxModelProviderInput): boolean {
  if (!SANDBOX_SUPPORTED_DRIVERS.has(provider.driver)) return false;
  if (provider.enabled === false || provider.status === "disabled") return false;
  if (provider.auth?.status === "unauthenticated") return false;
  return provider.models.length > 0;
}

export function deriveModelOptions(
  providers: ReadonlyArray<SandboxModelProviderInput>,
): readonly SandboxModelOption[] {
  const eligible = providers.filter(isSandboxEligibleProvider);
  const source =
    eligible.length > 0
      ? eligible
      : providers.filter((provider) => provider.enabled !== false && provider.models.length > 0);
  const options: SandboxModelOption[] = [];
  for (const provider of source) {
    const providerDisplayName = defaultProviderDisplayName(provider);
    for (const model of provider.models) {
      const supportsReasoningEffort = modelSupportsReasoningEffort(
        model,
        provider.modelCapabilityProfiles,
      );
      options.push({
        key: `${provider.driver}\u0000${provider.instanceId}\u0000${model.slug}`,
        providerKind: provider.driver,
        instanceId: provider.instanceId,
        providerDisplayName,
        ...(provider.accentColor ? { providerAccentColor: provider.accentColor } : {}),
        slug: model.slug,
        label: model.name || model.slug,
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        ...(model.badge ? { badge: model.badge } : {}),
        group: providerDisplayName,
        ...(model.isDefault ? { isDefault: true } : {}),
        ...(supportsReasoningEffort ? { supportsReasoningEffort: true } : {}),
      });
    }
  }
  return options;
}

export function groupModelOptions(
  options: ReadonlyArray<SandboxModelOption>,
): readonly SandboxModelGroup[] {
  const groups = new Map<string, SandboxModelGroup & { options: SandboxModelOption[] }>();
  for (const option of options) {
    let bucket = groups.get(option.instanceId);
    if (!bucket) {
      bucket = {
        instanceId: option.instanceId,
        providerKind: option.providerKind,
        name: option.providerDisplayName,
        ...(option.providerAccentColor ? { accentColor: option.providerAccentColor } : {}),
        options: [],
      };
      groups.set(option.instanceId, bucket);
    }
    bucket.options.push(option);
  }
  return [...groups.values()];
}

export function buildModelPolicyFromKeys(
  selectedKeys: ReadonlySet<string>,
  options: ReadonlyArray<SandboxModelOption>,
): AuthModelPolicy {
  // Omit host instanceId so collaborator allowlists match the sandbox's own provider instance.
  const byProvider = new Map<ProviderDriverKind, Set<string>>();
  for (const option of options) {
    if (!selectedKeys.has(option.key)) continue;
    let models = byProvider.get(option.providerKind);
    if (!models) {
      models = new Set<string>();
      byProvider.set(option.providerKind, models);
    }
    models.add(option.slug);
  }
  const allowedModels: AuthModelAllowlistEntry[] = [...byProvider.entries()].map(
    ([providerKind, models]) => ({
      providerKind,
      models: [...models],
    }),
  );
  return { allowedModels };
}

export function keysFromModelPolicy(
  policy: AuthModelPolicy | undefined,
  options: ReadonlyArray<SandboxModelOption>,
): Set<string> {
  if (!policy) return new Set(options.map((option) => option.key));
  const selected = new Set<string>();
  for (const option of options) {
    const matched = policy.allowedModels.some(
      (entry) =>
        entry.providerKind === option.providerKind &&
        (entry.instanceId === undefined || entry.instanceId === option.instanceId) &&
        entry.models.includes(option.slug),
    );
    if (matched) selected.add(option.key);
  }
  return selected;
}

export function countAllowedModels(policy: AuthModelPolicy | undefined): number | null {
  if (!policy) return null;
  return policy.allowedModels.reduce((sum, entry) => sum + entry.models.length, 0);
}

export function createSandboxEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const health = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:sandbox:health",
    tag: WS_METHODS.sandboxHealth,
    staleTimeMs: 0,
  });
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:sandbox:list",
    tag: WS_METHODS.sandboxList,
    staleTimeMs: 0,
  });
  const listCollaboratorSessions = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:sandbox:list-collaborator-sessions",
    tag: WS_METHODS.sandboxListCollaboratorSessions,
    staleTimeMs: 0,
  });

  const refreshHealth = (
    target: { readonly environmentId: Parameters<typeof health>[0]["environmentId"] },
    registry: AtomRegistry.AtomRegistry,
    exit: Exit.Exit<unknown, unknown>,
  ) =>
    Exit.isSuccess(exit)
      ? Effect.sync(() => {
          registry.refresh(health({ environmentId: target.environmentId, input: {} }));
        })
      : Effect.void;

  const refreshList = (
    target: { readonly environmentId: Parameters<typeof list>[0]["environmentId"] },
    registry: AtomRegistry.AtomRegistry,
    exit: Exit.Exit<unknown, unknown>,
  ) =>
    Exit.isSuccess(exit)
      ? Effect.sync(() => {
          registry.refresh(list({ environmentId: target.environmentId, input: {} }));
        })
      : Effect.void;

  const refreshSessionsAndList = (
    target: {
      readonly environmentId: Parameters<typeof listCollaboratorSessions>[0]["environmentId"];
      readonly input: {
        readonly sandboxId: Parameters<typeof listCollaboratorSessions>[0]["input"]["sandboxId"];
      };
    },
    registry: AtomRegistry.AtomRegistry,
    exit: Exit.Exit<unknown, unknown>,
  ) =>
    Exit.isSuccess(exit)
      ? Effect.sync(() => {
          registry.refresh(
            listCollaboratorSessions({
              environmentId: target.environmentId,
              input: { sandboxId: target.input.sandboxId },
            }),
          );
          registry.refresh(list({ environmentId: target.environmentId, input: {} }));
        })
      : Effect.void;

  return {
    health,
    checkHealth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:check-health",
      tag: WS_METHODS.sandboxHealth,
      onSettled: refreshHealth,
    }),
    list,
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:create",
      tag: WS_METHODS.sandboxCreate,
      onSettled: refreshList,
    }),
    rename: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:rename",
      tag: WS_METHODS.sandboxRename,
      onSettled: refreshList,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:start",
      tag: WS_METHODS.sandboxStart,
      onSettled: refreshList,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:stop",
      tag: WS_METHODS.sandboxStop,
      onSettled: refreshList,
    }),
    restart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:restart",
      tag: WS_METHODS.sandboxRestart,
      onSettled: refreshList,
    }),
    recreate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:recreate",
      tag: WS_METHODS.sandboxRecreate,
      onSettled: refreshList,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:delete",
      tag: WS_METHODS.sandboxDelete,
      onSettled: refreshList,
    }),
    resetWorkspaces: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:reset-workspaces",
      tag: WS_METHODS.sandboxResetWorkspaces,
      onSettled: refreshList,
    }),
    syncNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:sync-now",
      tag: WS_METHODS.sandboxSyncNow,
      onSettled: refreshList,
    }),
    createCollaboratorGrant: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:create-collaborator-grant",
      tag: WS_METHODS.sandboxCreateCollaboratorGrant,
      onSettled: refreshSessionsAndList,
    }),
    listCollaboratorSessions,
    updateCollaboratorModelPolicy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:update-collaborator-model-policy",
      tag: WS_METHODS.sandboxUpdateCollaboratorModelPolicy,
      onSettled: refreshSessionsAndList,
    }),
    revokeCollaboratorSession: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:revoke-collaborator-session",
      tag: WS_METHODS.sandboxRevokeCollaboratorSession,
      onSettled: refreshSessionsAndList,
    }),
    revokeShareLink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandbox:revoke-share-link",
      tag: WS_METHODS.sandboxRevokeShareLink,
      onSettled: refreshSessionsAndList,
    }),
    authSessionUpdateModelPolicy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:auth:session-update-model-policy",
      tag: WS_METHODS.authSessionUpdateModelPolicy,
    }),
  };
}
