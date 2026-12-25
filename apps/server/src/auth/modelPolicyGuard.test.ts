import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type AuthModelPolicy,
} from "@t3tools/contracts/auth";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { IsoDateTime } from "@t3tools/contracts/baseSchemas";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import type { SessionCredentialChange } from "./SessionStore.ts";
import {
  CallerModelPolicy,
  assertCommandModelPolicy,
  assertSandboxFilesystemBrowseAllowed,
  filterProvidersForModelPolicy,
  isModelSelectionAllowed,
  makePolicyFilteredProvidersStream,
  resolveFallbackTextGenerationModel,
  subscribeSessionPolicyChanges,
} from "./modelPolicyGuard.ts";

const makeModel = (
  slug: string,
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...overrides,
});

const makeProvider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<ServerProviderModel>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
  models: [...models],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const claudeProvider = makeProvider("claude_default", "claudeAgent", [
  makeModel("claude-opus-4-6", { name: "Claude Opus 4.6" }),
  makeModel("claude-sonnet-4-5", { name: "Claude Sonnet 4.5" }),
  makeModel("claude-haiku-4-5", { name: "Claude Haiku 4.5" }),
]);

const claudeWorkProvider = makeProvider("claude_work", "claudeAgent", [
  makeModel("claude-haiku-4-5", { name: "Claude Haiku 4.5" }),
]);

const codexProvider = makeProvider("codex_default", "codex", [
  makeModel("gpt-5", { name: "GPT-5" }),
  makeModel("gpt-5-mini", { name: "GPT-5 Mini" }),
]);

const antigravityProvider = makeProvider("antigravity_default", "antigravity", [
  makeModel("gemini-4-pro", { name: "Gemini 4 Pro" }),
  makeModel("gemini-4-flash-lite", { name: "Gemini 4 Flash Lite" }),
]);

const allProviders = [claudeProvider, claudeWorkProvider, codexProvider, antigravityProvider];

describe("filterProvidersForModelPolicy", () => {
  it("returns providers untouched when policy is null (unrestricted owner)", () => {
    expect(filterProvidersForModelPolicy(allProviders, null)).toEqual(allProviders);
  });

  it("drops unlisted and newly added upstream models and removes empty providers", () => {
    const policy: AuthModelPolicy = {
      allowedModels: [
        {
          providerKind: ProviderDriverKind.make("claudeAgent"),
          instanceId: ProviderInstanceId.make("claude_default"),
          models: ["claude-haiku-4-5"],
        },
      ],
    };
    const filtered = filterProvidersForModelPolicy(allProviders, policy);
    expect(filtered.map((p) => p.instanceId)).toEqual(["claude_default"]);
    expect(filtered[0]?.models.map((m) => m.slug)).toEqual(["claude-haiku-4-5"]);
  });

  it("denies all providers when allowedModels is empty", () => {
    expect(filterProvidersForModelPolicy(allProviders, { allowedModels: [] })).toEqual([]);
  });

  it("denies all providers when entry models array is empty", () => {
    const policy: AuthModelPolicy = {
      allowedModels: [{ providerKind: ProviderDriverKind.make("codex"), models: [] }],
    };
    expect(filterProvidersForModelPolicy(allProviders, policy)).toEqual([]);
  });

  it("filters workspaceSnapshots and updateRequiredModels fail-closed", () => {
    const provider = makeProvider(
      "antigravity_default",
      "antigravity",
      [makeModel("allowed"), makeModel("new-upstream")],
      {
        updateRequiredModels: [
          { slug: "allowed", name: "Allowed", minVersion: "2.0.0" },
          { slug: "secret-new", name: "Secret New", minVersion: "2.0.0" },
        ],
        workspaceSnapshots: [
          {
            cwd: "/workspaces/app",
            checkedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            slashCommands: [],
            skills: [],
            models: [makeModel("allowed"), makeModel("snapshot-extra")],
          },
        ],
      },
    );
    const filtered = filterProvidersForModelPolicy([provider], {
      allowedModels: [
        { providerKind: ProviderDriverKind.make("antigravity"), models: ["allowed"] },
      ],
    });
    expect(filtered[0]?.models.map((m) => m.slug)).toEqual(["allowed"]);
    expect(filtered[0]?.updateRequiredModels?.map((m) => m.slug)).toEqual(["allowed"]);
    expect(filtered[0]?.workspaceSnapshots?.[0]?.models?.map((m) => m.slug)).toEqual(["allowed"]);
  });
});

describe("isModelSelectionAllowed", () => {
  const policy: AuthModelPolicy = {
    allowedModels: [
      {
        providerKind: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("claude_default"),
        models: ["claude-sonnet-4-5"],
      },
    ],
  };

  it("returns true for null policy (owner)", () => {
    expect(
      isModelSelectionAllowed(
        { instanceId: ProviderInstanceId.make("unknown_instance"), model: "anything" },
        allProviders,
        null,
      ),
    ).toBe(true);
  });

  it("allows listed models on matching providerKind and instanceId", () => {
    expect(
      isModelSelectionAllowed(
        { instanceId: ProviderInstanceId.make("claude_default"), model: "claude-sonnet-4-5" },
        allProviders,
        policy,
      ),
    ).toBe(true);
  });

  it("rejects unlisted models, wrong instances, unknown providers, and empty policies", () => {
    expect(
      isModelSelectionAllowed(
        { instanceId: ProviderInstanceId.make("claude_default"), model: "claude-opus-4-6" },
        allProviders,
        policy,
      ),
    ).toBe(false);
    expect(
      isModelSelectionAllowed(
        { instanceId: ProviderInstanceId.make("claude_work"), model: "claude-sonnet-4-5" },
        allProviders,
        policy,
      ),
    ).toBe(false);
    expect(
      isModelSelectionAllowed(
        { instanceId: ProviderInstanceId.make("missing"), model: "claude-sonnet-4-5" },
        allProviders,
        policy,
      ),
    ).toBe(false);
    expect(
      isModelSelectionAllowed(
        { instanceId: ProviderInstanceId.make("claude_default"), model: "claude-sonnet-4-5" },
        allProviders,
        { allowedModels: [] },
      ),
    ).toBe(false);
  });
});

describe("resolveFallbackTextGenerationModel", () => {
  it("picks the lightest allowed usable model", () => {
    const policy: AuthModelPolicy = {
      allowedModels: [
        {
          providerKind: ProviderDriverKind.make("claudeAgent"),
          instanceId: ProviderInstanceId.make("claude_default"),
          models: ["claude-opus-4-6", "claude-haiku-4-5"],
        },
      ],
    };
    expect(resolveFallbackTextGenerationModel(allProviders, policy)).toEqual({
      instanceId: ProviderInstanceId.make("claude_default"),
      model: "claude-haiku-4-5",
    });
  });

  it("picks the first allowed model when no lightness hint matches", () => {
    const custom = makeProvider("custom_default", "codex", [makeModel("alpha"), makeModel("beta")]);
    const policy: AuthModelPolicy = {
      allowedModels: [
        { providerKind: ProviderDriverKind.make("codex"), models: ["alpha", "beta"] },
      ],
    };
    expect(resolveFallbackTextGenerationModel([custom], policy)).toEqual({
      instanceId: ProviderInstanceId.make("custom_default"),
      model: "alpha",
    });
  });

  it("skips unusable providers/models and returns null when none qualify", () => {
    const disabled = makeProvider("codex_disabled", "codex", [makeModel("gpt-5-mini")], {
      enabled: false,
    });
    const noTextGen = makeProvider("codex_notext", "codex", [
      makeModel("gpt-5-mini", { supportsTextGeneration: false }),
    ]);
    const policy: AuthModelPolicy = {
      allowedModels: [{ providerKind: ProviderDriverKind.make("codex"), models: ["gpt-5-mini"] }],
    };
    expect(resolveFallbackTextGenerationModel([disabled, noTextGen], policy)).toBeNull();
    expect(resolveFallbackTextGenerationModel(allProviders, { allowedModels: [] })).toBeNull();
  });
});

describe("Review Focus #3: revoked persisted thread model and text generation fallback", () => {
  it.effect(
    "rejects message.dispatch on an existing thread whose persisted modelSelection was removed from modelPolicy",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-existing");
        const persistedSelection: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-opus-4-6",
        };
        const narrowedPolicy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-haiku-4-5"],
            },
          ],
        };
        const dispatchCmd = {
          type: "message.dispatch" as const,
          commandId: CommandId.make("cmd-dispatch"),
          threadId,
          messageId: MessageId.make("msg-1"),
          text: "Continue working",
          attachments: [],
          dispatchMode: { type: "start_immediately" as const },
          createdBy: "user" as const,
          creationSource: "web" as const,
        } satisfies OrchestrationV2Command;
        const error = yield* assertCommandModelPolicy({
          command: dispatchCmd,
          providers: allProviders,
          policy: narrowedPolicy,
          getThreadModelSelection: () => Effect.succeed(persistedSelection),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        }).pipe(Effect.flip);
        expect(error._tag).toBe("EnvironmentAuthorizationError");
        expect(error.requiredPermission).toBe("providers:manage");

        // An explicit allowed override succeeds.
        yield* assertCommandModelPolicy({
          command: {
            ...dispatchCmd,
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_default"),
              model: "claude-haiku-4-5",
            },
          },
          providers: allProviders,
          policy: narrowedPolicy,
          getThreadModelSelection: () => Effect.succeed(persistedSelection),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        });
      }),
  );

  it.effect(
    "rejects disallowed thread.model-selection.set, provider.switch, thread.fork, and delegated_task.request",
    () =>
      Effect.gen(function* () {
        const policy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-haiku-4-5"],
            },
          ],
        };
        const disallowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-opus-4-6",
        };
        const commands: ReadonlyArray<OrchestrationV2Command> = [
          {
            type: "thread.model-selection.set",
            commandId: CommandId.make("cmd-model"),
            threadId: ThreadId.make("t-1"),
            modelSelection: disallowed,
          },
          {
            type: "provider.switch",
            commandId: CommandId.make("cmd-switch"),
            threadId: ThreadId.make("t-1"),
            modelSelection: disallowed,
          },
          {
            type: "thread.fork",
            commandId: CommandId.make("cmd-fork"),
            sourceThreadId: ThreadId.make("t-source"),
            targetThreadId: ThreadId.make("t-fork"),
            sourcePoint: { type: "latest_stable" },
            createdBy: "user",
            creationSource: "web",
          },
          {
            type: "delegated_task.request",
            commandId: CommandId.make("cmd-delegate"),
            parentThreadId: ThreadId.make("t-parent"),
            parentRunId: RunId.make("run-1"),
            parentNodeId: NodeId.make("node-1"),
            task: "Do work",
            modelSelection: disallowed,
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
          },
        ];
        for (const command of commands) {
          const error = yield* assertCommandModelPolicy({
            command,
            providers: allProviders,
            policy,
            getThreadModelSelection: () => Effect.succeed(disallowed),
            getRunModelSelection: () => Effect.undefined,
            getQueuedRunModelSelections: () => Effect.succeed([]),
            isMessageModeRuntimeRequest: () => Effect.succeed(false),
          }).pipe(Effect.flip);
          expect(error._tag).toBe("EnvironmentAuthorizationError");
        }
      }),
  );

  it.effect(
    "fails closed for queue.resume when any queued run or persisted thread model is disallowed",
    () =>
      Effect.gen(function* () {
        const policy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-haiku-4-5"],
            },
          ],
        };
        const allowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-haiku-4-5",
        };
        const disallowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-opus-4-6",
        };
        const resumeCmd: OrchestrationV2Command = {
          type: "queue.resume",
          commandId: CommandId.make("cmd-resume"),
          threadId: ThreadId.make("t-1"),
        };

        const queuedError = yield* assertCommandModelPolicy({
          command: resumeCmd,
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(allowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([allowed, disallowed]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        }).pipe(Effect.flip);
        expect(queuedError._tag).toBe("EnvironmentAuthorizationError");

        const threadError = yield* assertCommandModelPolicy({
          command: resumeCmd,
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(disallowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        }).pipe(Effect.flip);
        expect(threadError._tag).toBe("EnvironmentAuthorizationError");

        yield* assertCommandModelPolicy({
          command: resumeCmd,
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(allowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([allowed]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        });
      }),
  );

  it.effect(
    "checks persisted thread model for message-mode runtime-request.respond when modelSelection is omitted",
    () =>
      Effect.gen(function* () {
        const policy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-haiku-4-5"],
            },
          ],
        };
        const disallowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-opus-4-6",
        };
        const respondCmd: OrchestrationV2Command = {
          type: "runtime-request.respond",
          commandId: CommandId.make("cmd-respond"),
          threadId: ThreadId.make("t-1"),
          requestId: RuntimeRequestId.make("req-1"),
        };

        const error = yield* assertCommandModelPolicy({
          command: respondCmd,
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(disallowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(true),
        }).pipe(Effect.flip);
        expect(error._tag).toBe("EnvironmentAuthorizationError");

        // Non-message-mode answers do not start a turn with the thread model.
        yield* assertCommandModelPolicy({
          command: respondCmd,
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(disallowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        });

        // Explicit disallowed override is rejected regardless of request capability.
        const overrideError = yield* assertCommandModelPolicy({
          command: { ...respondCmd, modelSelection: disallowed },
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(disallowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        }).pipe(Effect.flip);
        expect(overrideError._tag).toBe("EnvironmentAuthorizationError");

        // Message-mode respond with an allowed override is still rejected if thread or queued run model is disallowed.
        const allowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-haiku-4-5",
        };
        const messageModeThreadError = yield* assertCommandModelPolicy({
          command: { ...respondCmd, modelSelection: allowed },
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(disallowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([]),
          isMessageModeRuntimeRequest: () => Effect.succeed(true),
        }).pipe(Effect.flip);
        expect(messageModeThreadError._tag).toBe("EnvironmentAuthorizationError");

        // Decline and cancel bypass model checks so pending questions can always be dismissed.
        for (const decision of ["decline", "cancel"] as const) {
          yield* assertCommandModelPolicy({
            command: { ...respondCmd, decision, modelSelection: disallowed },
            providers: allProviders,
            policy,
            getThreadModelSelection: () => Effect.die("must not query thread model"),
            getRunModelSelection: () => Effect.die("must not query run model"),
            getQueuedRunModelSelections: () => Effect.die("must not query queued models"),
            isMessageModeRuntimeRequest: () => Effect.die("must not query request capability"),
          });
        }
      }),
  );

  it.effect(
    "rejects message.dispatch without modelSelection when a queued run model is disallowed",
    () =>
      Effect.gen(function* () {
        const policy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-haiku-4-5"],
            },
          ],
        };
        const allowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-haiku-4-5",
        };
        const disallowed: ModelSelection = {
          instanceId: ProviderInstanceId.make("claude_default"),
          model: "claude-opus-4-6",
        };
        const err = yield* assertCommandModelPolicy({
          command: {
            type: "message.dispatch",
            commandId: CommandId.make("cmd-dispatch-queued"),
            threadId: ThreadId.make("t-1"),
            messageId: MessageId.make("m-1"),
            text: "Follow up",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          },
          providers: allProviders,
          policy,
          getThreadModelSelection: () => Effect.succeed(allowed),
          getRunModelSelection: () => Effect.undefined,
          getQueuedRunModelSelections: () => Effect.succeed([disallowed]),
          isMessageModeRuntimeRequest: () => Effect.succeed(false),
        }).pipe(Effect.flip);
        expect(err._tag).toBe("EnvironmentAuthorizationError");
      }),
  );

  it.effect("propagates lookup read errors instead of failing open", () =>
    Effect.gen(function* () {
      const policy: AuthModelPolicy = {
        allowedModels: [
          {
            providerKind: ProviderDriverKind.make("claudeAgent"),
            instanceId: ProviderInstanceId.make("claude_default"),
            models: ["claude-haiku-4-5"],
          },
        ],
      };
      const dbFailure = { _tag: "DbReadFailure" as const };
      const err = yield* assertCommandModelPolicy({
        command: {
          type: "message.dispatch",
          commandId: CommandId.make("cmd-db-err"),
          threadId: ThreadId.make("t-1"),
          messageId: MessageId.make("m-1"),
          text: "Hi",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        },
        providers: allProviders,
        policy,
        getThreadModelSelection: () => Effect.fail(dbFailure),
        getRunModelSelection: () => Effect.undefined,
        getQueuedRunModelSelections: () => Effect.succeed([]),
        isMessageModeRuntimeRequest: () => Effect.succeed(false),
      }).pipe(Effect.flip);
      expect(err).toEqual(dbFailure);
    }),
  );

  it.effect(
    "TextGeneration falls back to the lightest allowed model under CallerModelPolicy and never invokes a disallowed model",
    () =>
      Effect.gen(function* () {
        const invoked: Array<ModelSelection> = [];
        const makeInstance = (snapshot: ServerProvider) =>
          ({
            instanceId: snapshot.instanceId,
            driver: snapshot.driver,
            investigatesCheckout: true,
            snapshot: { getSnapshot: Effect.succeed(snapshot) },
            textGeneration: {
              generateCommitMessage: (input: { modelSelection: ModelSelection }) => {
                invoked.push(input.modelSelection);
                return Effect.succeed({ subject: "ok", body: "" });
              },
              generatePrContent: (input: { modelSelection: ModelSelection }) => {
                invoked.push(input.modelSelection);
                return Effect.succeed({ title: "ok", body: "" });
              },
              generateBranchName: (input: { modelSelection: ModelSelection }) => {
                invoked.push(input.modelSelection);
                return Effect.succeed({ branch: "feat/ok" });
              },
              generateThreadTitle: (input: { modelSelection: ModelSelection }) => {
                invoked.push(input.modelSelection);
                return Effect.succeed({ title: "Ok title" });
              },
              generateReviewGuide: (input: { modelSelection: ModelSelection }) => {
                invoked.push(input.modelSelection);
                return Effect.succeed({ stops: [] });
              },
              generateTranscriptionPostProcessing: (input: { modelSelection: ModelSelection }) => {
                invoked.push(input.modelSelection);
                return Effect.succeed({ text: "ok" });
              },
            },
          }) as never;

        const textGen = yield* TextGeneration.make.pipe(
          Effect.provide(ProviderInstallationGate.layer),
          Effect.provideService(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          } as never),
          Effect.provideService(
            SourceControlProviderRegistry.SourceControlProviderRegistry,
            {} as never,
          ),
          Effect.provideService(
            ProviderInstanceRegistry.ProviderInstanceRegistry,
            ProviderInstanceRegistry.ProviderInstanceRegistry.of({
              listInstances: Effect.succeed([makeInstance(claudeProvider)]),
              getInstance: (id: ProviderInstanceId) =>
                Effect.succeed(
                  id === claudeProvider.instanceId ? makeInstance(claudeProvider) : undefined,
                ),
            } as never),
          ),
          Effect.provideService(TextGenerators.TextGenerators, {
            runner: () => Effect.undefined,
          } as never),
        );

        const policy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-sonnet-4-5", "claude-haiku-4-5"],
            },
          ],
        };

        const title = yield* textGen
          .generateThreadTitle({
            cwd: "/workspaces/app",
            message: "Hello",
            attachments: [],
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_default"),
              model: "claude-opus-4-6",
            },
            projectId: ProjectId.make("proj-1"),
          })
          .pipe(Effect.provideService(CallerModelPolicy, policy));

        expect(title).toEqual({ title: "Ok title" });
        expect(invoked).toEqual([
          {
            instanceId: ProviderInstanceId.make("claude_default"),
            model: "claude-haiku-4-5",
          },
        ]);

        // Deny-all policy fails without calling the provider at all.
        invoked.length = 0;
        const err = yield* textGen
          .generateThreadTitle({
            cwd: "/workspaces/app",
            message: "Hello",
            attachments: [],
            modelSelection: {
              instanceId: ProviderInstanceId.make("claude_default"),
              model: "claude-opus-4-6",
            },
            projectId: ProjectId.make("proj-1"),
          })
          .pipe(Effect.provideService(CallerModelPolicy, { allowedModels: [] }), Effect.flip);
        expect(err._tag).toBe("TextGenerationError");
        expect(invoked).toEqual([]);
      }),
  );
});

describe("makePolicyFilteredProvidersStream", () => {
  it.effect("re-emits filtered providers on sessionPolicyUpdated for the target session only", () =>
    Effect.gen(function* () {
      const targetSessionId = AuthSessionId.make("sess-collab");
      const otherSessionId = AuthSessionId.make("sess-other");
      const changes = yield* PubSub.unbounded<SessionCredentialChange>();
      const initialPolicy: AuthModelPolicy = {
        allowedModels: [
          {
            providerKind: ProviderDriverKind.make("claudeAgent"),
            instanceId: ProviderInstanceId.make("claude_default"),
            models: ["claude-sonnet-4-5", "claude-haiku-4-5"],
          },
        ],
      };
      const stream = yield* makePolicyFilteredProvidersStream({
        rawProviders: Stream.succeed([claudeProvider]),
        initialPolicy,
        sessionChanges: Stream.fromPubSub(changes),
        sessionId: targetSessionId,
      });

      const fiber = yield* stream.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
      // Ignore event for another session, then narrow target session.
      yield* Effect.yieldNow;
      yield* PubSub.publish(changes, {
        type: "sessionPolicyUpdated",
        sessionId: otherSessionId,
        modelPolicy: { allowedModels: [] },
      });
      yield* PubSub.publish(changes, {
        type: "sessionPolicyUpdated",
        sessionId: targetSessionId,
        modelPolicy: {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-haiku-4-5"],
            },
          ],
        },
      });
      const emitted = yield* Fiber.join(fiber);
      expect(emitted[0]?.[0]?.models.map((m) => m.slug)).toEqual([
        "claude-sonnet-4-5",
        "claude-haiku-4-5",
      ]);
      expect(emitted[1]?.[0]?.models.map((m) => m.slug)).toEqual(["claude-haiku-4-5"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "buffers policy updates published between subscribeSessionPolicyChanges and stream creation",
    () =>
      Effect.gen(function* () {
        const targetSessionId = AuthSessionId.make("sess-toctou");
        const changes = yield* PubSub.unbounded<SessionCredentialChange>();
        const initialPolicy: AuthModelPolicy = {
          allowedModels: [
            {
              providerKind: ProviderDriverKind.make("claudeAgent"),
              instanceId: ProviderInstanceId.make("claude_default"),
              models: ["claude-sonnet-4-5", "claude-haiku-4-5"],
            },
          ],
        };
        const policyQueue = yield* subscribeSessionPolicyChanges(
          Stream.fromPubSub(changes),
          targetSessionId,
        );
        // Simulate a narrowing event landing before the initial snapshot finishes loading.
        yield* PubSub.publish(changes, {
          type: "sessionPolicyUpdated",
          sessionId: targetSessionId,
          modelPolicy: {
            allowedModels: [
              {
                providerKind: ProviderDriverKind.make("claudeAgent"),
                instanceId: ProviderInstanceId.make("claude_default"),
                models: ["claude-haiku-4-5"],
              },
            ],
          },
        });
        const stream = yield* makePolicyFilteredProvidersStream({
          rawProviders: Stream.succeed([claudeProvider]),
          initialPolicy,
          policyQueue,
        });
        const emitted = yield* stream.pipe(Stream.take(2), Stream.runCollect);
        expect(emitted[0]?.[0]?.models.map((m) => m.slug)).toEqual([
          "claude-sonnet-4-5",
          "claude-haiku-4-5",
        ]);
        expect(emitted[1]?.[0]?.models.map((m) => m.slug)).toEqual(["claude-haiku-4-5"]);
      }).pipe(Effect.scoped),
  );
});

describe("assertSandboxFilesystemBrowseAllowed", () => {
  it.effect(
    "rejects paths outside T3_SANDBOX_WORKSPACES_ROOT (including symlink escape) and clamps root for collaborators",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempBase = yield* fs.makeTempDirectoryScoped({ prefix: "t3-browse-guard-" });
        const workspacesRoot = path.join(tempBase, "workspaces");
        const repoDir = path.join(workspacesRoot, "repo");
        const outsideDir = path.join(tempBase, "outside");
        const escapeLink = path.join(workspacesRoot, "escape-link");
        yield* fs.makeDirectory(repoDir, { recursive: true });
        yield* fs.makeDirectory(outsideDir, { recursive: true });
        yield* fs.symlink(outsideDir, escapeLink);

        const collabScopes = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];
        for (const partialPath of [
          "/var/lib/bud-sandbox/userdata",
          "/etc",
          path.join(workspacesRoot, "..", "outside"),
          escapeLink,
          `${escapeLink}/`,
          "~",
        ]) {
          const err = yield* assertSandboxFilesystemBrowseAllowed({
            input: { partialPath, includeVolumes: true },
            scopes: collabScopes,
            sandboxRoot: workspacesRoot,
            homeDirectory: tempBase,
            path,
            fileSystem: fs,
          }).pipe(Effect.flip);
          expect(err._tag).toBe("EnvironmentAuthorizationError");
          expect(err.requiredPermission).toBe(AuthSettingsWriteScope);
        }

        // Exact root without trailing slash must be clamped to include trailing separator so parentPath stays inside root.
        const clamped = yield* assertSandboxFilesystemBrowseAllowed({
          input: { partialPath: workspacesRoot, includeVolumes: true },
          scopes: collabScopes,
          sandboxRoot: workspacesRoot,
          homeDirectory: tempBase,
          path,
          fileSystem: fs,
        });
        expect(clamped.partialPath.endsWith(path.sep)).toBe(true);
        expect(clamped.includeVolumes).toBe(false);

        // Allowed child inside workspacesRoot passes with includeVolumes cleared.
        const allowed = yield* assertSandboxFilesystemBrowseAllowed({
          input: { partialPath: repoDir, includeVolumes: true },
          scopes: collabScopes,
          sandboxRoot: workspacesRoot,
          homeDirectory: tempBase,
          path,
          fileSystem: fs,
        });
        expect(allowed.partialPath).toBe(repoDir);
        expect(allowed.includeVolumes).toBe(false);

        // Owner with AuthSettingsWriteScope is unrestricted.
        const owner = yield* assertSandboxFilesystemBrowseAllowed({
          input: { partialPath: "/etc", includeVolumes: true },
          scopes: [AuthAccessReadScope, AuthSettingsWriteScope],
          sandboxRoot: workspacesRoot,
          homeDirectory: tempBase,
          path,
          fileSystem: fs,
        });
        expect(owner.partialPath).toBe("/etc");
        expect(owner.includeVolumes).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );
});
