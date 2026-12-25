import {
  AuthCollaboratorClientScopes,
  AuthCollaboratorTerminalScopes,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SandboxId, type SandboxSummary } from "@t3tools/contracts/sandbox";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "@effect/vitest";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import { runAtomCommand } from "../state/runtime.ts";
import * as EnvironmentSessions from "../state/environmentSessions.ts";
import {
  buildModelPolicyFromKeys,
  countAllowedModels,
  createSandboxEnvironmentAtoms,
  deriveModelOptions,
  findFirstAllowedFallbackModel,
  groupModelOptions,
  isSharedRestrictedEnvironment,
  isSharedRestrictedSession,
  keysFromModelPolicy,
} from "./sandboxClient.ts";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

function makeSession(overrides: Partial<AuthSessionState>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
    ...overrides,
  };
}

describe("isSharedRestrictedEnvironment", () => {
  it("returns true for collaborator scopes that lack settings:write and providers:manage", () => {
    expect(isSharedRestrictedEnvironment(AuthCollaboratorClientScopes)).toBe(true);
    expect(
      isSharedRestrictedEnvironment([
        ...AuthCollaboratorClientScopes,
        ...AuthCollaboratorTerminalScopes,
      ]),
    ).toBe(true);
    expect(isSharedRestrictedEnvironment([AuthOrchestrationReadScope])).toBe(true);
    expect(isSharedRestrictedEnvironment([AuthOrchestrationOperateScope])).toBe(true);
  });

  it("returns false for full-access/owner scopes and unrelated or empty scopes", () => {
    expect(isSharedRestrictedEnvironment(AuthStandardClientScopes)).toBe(false);
    expect(
      isSharedRestrictedEnvironment([AuthOrchestrationReadScope, AuthSettingsWriteScope]),
    ).toBe(false);
    expect(
      isSharedRestrictedEnvironment([AuthOrchestrationOperateScope, AuthProvidersManageScope]),
    ).toBe(false);
    expect(isSharedRestrictedEnvironment([])).toBe(false);
    expect(isSharedRestrictedEnvironment(undefined)).toBe(false);
  });
});

describe("isSharedRestrictedSession", () => {
  it("checks authenticated session permissions first and falls back to scopes", () => {
    expect(
      isSharedRestrictedSession(
        makeSession({
          permissions: [...AuthCollaboratorClientScopes],
          scopes: [...AuthStandardClientScopes],
        }),
      ),
    ).toBe(true);
    expect(
      isSharedRestrictedSession(
        makeSession({
          permissions: [...AuthStandardClientScopes],
        }),
      ),
    ).toBe(false);
    expect(
      isSharedRestrictedSession(
        makeSession({
          authenticated: false,
          permissions: [...AuthCollaboratorClientScopes],
        }),
      ),
    ).toBe(false);
    expect(isSharedRestrictedSession(null)).toBe(false);
  });
});

describe("findFirstAllowedFallbackModel", () => {
  const providers = [
    {
      instanceId: "antigravity-main",
      driver: "antigravity",
      displayName: "Antigravity",
      enabled: true,
      models: [
        { slug: "gemini-2.5-pro", name: "Gemini 2.5 Pro", isCustom: false },
        { slug: "gemini-2.5-flash", name: "Gemini 2.5 Flash", isCustom: false },
      ],
    },
    {
      instanceId: "claude-main",
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      models: [{ slug: "claude-sonnet-4", name: "Claude Sonnet 4", isCustom: false }],
    },
  ];

  it("reports not missing when the selected model is still listed", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-main", model: "gemini-2.5-pro" },
        providers,
      }),
    ).toEqual({ isMissing: false });
  });

  it("picks the first remaining model on the same provider when a model was removed", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-main", model: "gemini-ultra-removed" },
        providers,
      }),
    ).toEqual({
      isMissing: true,
      fallback: {
        instanceId: "antigravity-main",
        model: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        providerLabel: "Antigravity",
      },
    });
  });

  it("falls back to another enabled provider when the original provider has no models", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-empty", model: "gemini-2.5-pro" },
        providers: [
          {
            instanceId: "antigravity-empty",
            driver: "antigravity",
            displayName: "Antigravity",
            enabled: true,
            models: [],
          },
          providers[1]!,
        ],
      }),
    ).toEqual({
      isMissing: true,
      fallback: {
        instanceId: "claude-main",
        model: "claude-sonnet-4",
        label: "Claude Sonnet 4",
        providerLabel: "Claude",
      },
    });
  });

  it("returns null fallback when no models remain available", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-main", model: "gemini-2.5-pro" },
        providers: [
          {
            instanceId: "antigravity-main",
            driver: "antigravity",
            displayName: "Antigravity",
            enabled: true,
            models: [],
          },
        ],
      }),
    ).toEqual({
      isMissing: true,
      fallback: null,
    });
  });
});

describe("sandbox model policy helpers", () => {
  const providerList = [
    {
      driver: ProviderDriverKind.make("antigravity"),
      instanceId: ProviderInstanceId.make("ag-1"),
      models: [
        { slug: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
        { slug: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
      ],
    },
    {
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("cl-1"),
      models: [{ slug: "claude-sonnet-4", name: "Claude Sonnet 4" }],
    },
  ];

  it("prefers Antigravity models when present and round-trips policies", () => {
    const options = deriveModelOptions(providerList);
    expect(options.map((option) => option.slug)).toEqual(["gemini-2.5-pro", "gemini-2.5-flash"]);
    const policy = buildModelPolicyFromKeys(new Set([options[0]!.key]), options);
    expect(policy).toEqual({
      allowedModels: [
        {
          providerKind: ProviderDriverKind.make("antigravity"),
          models: ["gemini-2.5-pro"],
        },
      ],
    });
    expect([...keysFromModelPolicy(policy, options)]).toEqual([options[0]!.key]);
    expect(countAllowedModels(policy)).toBe(1);
    expect(countAllowedModels(undefined)).toBeNull();
  });

  it("includes enabled Antigravity and Codex models, skips disabled providers, and detects reasoning effort", () => {
    const options = deriveModelOptions([
      {
        driver: ProviderDriverKind.make("antigravity"),
        instanceId: ProviderInstanceId.make("ag-1"),
        displayName: "Antigravity",
        enabled: true,
        modelCapabilityProfiles: {
          "thinking-profile": [
            {
              id: "thought_level",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
        models: [
          {
            slug: "gemini-4-neon",
            name: "Gemini 4 Neon",
            isDefault: true,
            capabilities: { optionProfileId: "thinking-profile" },
          },
          {
            slug: "claude-sonnet-5-5",
            name: "Claude Sonnet 5.5",
            capabilities: {
              optionDescriptors: [
                {
                  id: "reasoning",
                  label: "Reasoning",
                  type: "select",
                  role: "reasoning",
                  options: [{ id: "high", label: "High" }],
                },
              ],
            },
          },
        ],
      },
      {
        driver: ProviderDriverKind.make("codex"),
        instanceId: ProviderInstanceId.make("codex-1"),
        displayName: "Codex",
        enabled: true,
        models: [{ slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", capabilities: null }],
      },
      {
        driver: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("cl-disabled"),
        displayName: "Claude",
        enabled: false,
        models: [{ slug: "claude-opus-4", name: "Claude Opus 4", capabilities: null }],
      },
    ]);

    expect(
      options.map((option) => [option.group, option.slug, Boolean(option.supportsReasoningEffort)]),
    ).toEqual([
      ["Antigravity", "gemini-4-neon", true],
      ["Antigravity", "claude-sonnet-5-5", true],
      ["Codex", "gpt-6.3-astra", false],
    ]);
    expect(groupModelOptions(options).map((group) => [group.name, group.options.length])).toEqual([
      ["Antigravity", 2],
      ["Codex", 1],
    ]);
  });
});

describe("createSandboxEnvironmentAtoms onSettled refresh", () => {
  const envId = EnvironmentId.make("sandbox-env");
  const sandboxId = SandboxId.make("sbx-1");
  const sampleSandbox: SandboxSummary = {
    id: sandboxId,
    name: "Frontend",
    containerName: "t3-sbx-1",
    loopbackPort: 4210,
    tunnelUrl: "https://sbx-1.trycloudflare.com",
    customHttpsUrl: null,
    publicUrl: "https://sbx-1.trycloudflare.com",
    status: "running",
    authSyncStatus: "synced",
    authSyncedAt: "2026-12-25T09:55:00.000Z",
    cliVersion: "1.4.2",
    cliSyncedAt: "2026-12-25T09:55:00.000Z",
    lastError: null,
    diskUsageBytes: 1024,
    activeCollaboratorSessions: 0,
    createdAt: "2026-12-25T09:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
  };

  it.effect(
    "refreshes mounted health, list, and collaborator session queries after commands succeed",
    () =>
      Effect.gen(function* () {
        let healthCalls = 0;
        let listCalls = 0;
        let sessionCalls = 0;
        const healthRefreshed = yield* Deferred.make<void>();
        const listAfterCreate = yield* Deferred.make<void>();
        const listAfterGrant = yield* Deferred.make<void>();
        const sessionsAfterGrant = yield* Deferred.make<void>();
        const rpcSession = {
          initialConfig: Effect.succeed({ environment: { capabilities: {} } }),
          client: {
            [WS_METHODS.sandboxHealth]: () =>
              Effect.sync(() => {
                healthCalls += 1;
                if (healthCalls >= 3) {
                  Deferred.doneUnsafe(healthRefreshed, Effect.void);
                }
                return {
                  available: healthCalls >= 3,
                  detail: healthCalls >= 3 ? null : "stopped",
                  checkedAt: "2026-12-25T10:00:00.000Z",
                };
              }),
            [WS_METHODS.sandboxList]: () =>
              Effect.sync(() => {
                listCalls += 1;
                if (listCalls >= 2) {
                  Deferred.doneUnsafe(listAfterCreate, Effect.void);
                }
                if (listCalls >= 3) {
                  Deferred.doneUnsafe(listAfterGrant, Effect.void);
                }
                return listCalls >= 2 ? [sampleSandbox] : [];
              }),
            [WS_METHODS.sandboxCreate]: () => Effect.succeed(sampleSandbox),
            [WS_METHODS.sandboxListCollaboratorSessions]: () =>
              Effect.sync(() => {
                sessionCalls += 1;
                if (sessionCalls >= 2) {
                  Deferred.doneUnsafe(sessionsAfterGrant, Effect.void);
                }
                return [];
              }),
            [WS_METHODS.sandboxCreateCollaboratorGrant]: () =>
              Effect.succeed({
                sandboxId,
                pairingLinkId: "link-1",
                credential: "tok-1",
                pairingUrl: "https://sbx-1.trycloudflare.com/pair#tok-1",
                expiresAt: DateTime.makeUnsafe("2026-12-26T10:00:00.000Z"),
                maxSessionExpiresAt: DateTime.makeUnsafe("2026-12-26T10:00:00.000Z"),
                scopes: ["orchestration:read", "orchestration:operate"],
                modelPolicy: { allowedModels: [] },
              }),
          },
        } as unknown as RpcSession.RpcSession;

        const supervisorState = yield* SubscriptionRef.make<SupervisorConnectionState>({
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          network: "online",
          phase: "connected",
          attempt: 1,
          generation: 1,
        });
        const supervisorSession = yield* SubscriptionRef.make(Option.some(rpcSession));
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: new PrimaryConnectionTarget({
            environmentId: envId,
            label: "Sandbox Host",
            httpBaseUrl: "https://sandbox.example.test",
            wsBaseUrl: "wss://sandbox.example.test",
          }),
          state: supervisorState,
          session: supervisorSession,
          prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
        const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
          run: <A, E, R>(_id: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
            Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          followStream: <A, E, R>(_id: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          stateChanges: () => SubscriptionRef.changes(supervisorState),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const ownerSessionState: AuthSessionState = {
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
            sessionCookieName: "t3_session",
          },
          scopes: [...AuthStandardClientScopes],
          permissions: [...AuthStandardClientScopes],
        };
        const httpClient = HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(ownerSessionState))),
        );
        const target = new PrimaryConnectionTarget({
          environmentId: envId,
          label: "Sandbox Host",
          httpBaseUrl: "https://sandbox.example.test",
          wsBaseUrl: "wss://sandbox.example.test",
        });
        const preparedConnection: PreparedConnection = {
          environmentId: envId,
          label: "Sandbox Host",
          httpBaseUrl: "https://sandbox.example.test",
          socketUrl: "wss://sandbox.example.test",
          httpAuthorization: null,
          target,
        };
        const environmentSessions = EnvironmentSessions.EnvironmentSessions.of({
          initialConfig: () => Stream.succeed(Option.none()),
          preparedConnection: () => Stream.succeed(Option.some(preparedConnection)),
          transportSession: () => Stream.succeed(Option.some(rpcSession)),
        } as unknown as EnvironmentSessions.EnvironmentSessions["Service"]);
        const runtime = Atom.runtime(
          Layer.mergeAll(
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
            Layer.succeed(EnvironmentSessions.EnvironmentSessions, environmentSessions),
            Layer.succeed(HttpClient.HttpClient, httpClient),
          ),
        );
        const atoms = createSandboxEnvironmentAtoms(runtime);
        const registry = AtomRegistry.make();
        const healthAtom = atoms.health({ environmentId: envId, input: {} });
        const listAtom = atoms.list({ environmentId: envId, input: {} });
        const sessionsAtom = atoms.listCollaboratorSessions({
          environmentId: envId,
          input: { sandboxId },
        });
        const unmounts = [
          registry.mount(healthAtom),
          registry.mount(listAtom),
          registry.mount(sessionsAtom),
        ];
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const unmount of unmounts) unmount();
            registry.dispose();
          }),
        );

        yield* AtomRegistry.getResult(registry, healthAtom, { suspendOnWaiting: true });
        yield* AtomRegistry.getResult(registry, listAtom, { suspendOnWaiting: true });
        yield* AtomRegistry.getResult(registry, sessionsAtom, { suspendOnWaiting: true });
        expect(healthCalls).toBe(1);
        expect(listCalls).toBe(1);
        expect(sessionCalls).toBe(1);

        const checkHealthResult = yield* Effect.promise(() =>
          runAtomCommand(registry, atoms.checkHealth, { environmentId: envId, input: {} }),
        );
        expect(AsyncResult.isSuccess(checkHealthResult)).toBe(true);
        yield* Deferred.await(healthRefreshed);
        expect(healthCalls).toBe(3); // initial + command + onSettled refresh
        const refreshedHealth = yield* AtomRegistry.getResult(registry, healthAtom, {
          suspendOnWaiting: true,
        });
        expect(refreshedHealth.available).toBe(true);

        const createResult = yield* Effect.promise(() =>
          runAtomCommand(registry, atoms.create, {
            environmentId: envId,
            input: { name: "Frontend" },
          }),
        );
        expect(AsyncResult.isSuccess(createResult)).toBe(true);
        yield* Deferred.await(listAfterCreate);
        expect(listCalls).toBe(2);
        const refreshedList = yield* AtomRegistry.getResult(registry, listAtom, {
          suspendOnWaiting: true,
        });
        expect(refreshedList).toHaveLength(1);

        const grantResult = yield* Effect.promise(() =>
          runAtomCommand(registry, atoms.createCollaboratorGrant, {
            environmentId: envId,
            input: { sandboxId, modelPolicy: { allowedModels: [] } },
          }),
        );
        expect(AsyncResult.isSuccess(grantResult)).toBe(true);
        yield* Deferred.await(sessionsAfterGrant);
        yield* Deferred.await(listAfterGrant);
        expect(sessionCalls).toBe(2);
        expect(listCalls).toBe(3);

        // Ensure AsyncResult import stays typed cleanly with mounted values.
        expect(AsyncResult.isSuccess(registry.get(listAtom))).toBe(true);
      }),
  );
});
