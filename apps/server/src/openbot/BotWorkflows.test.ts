import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { OpenBotWorkflowGraph } from "@t3tools/contracts/openbotWorkflows";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { makeBotWorkflows } from "./BotWorkflows.ts";
import { makeWorkflowServices } from "./WorkflowServices.ts";
import { idleDeliveryPort } from "./channelHooks.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot } from "./OpenBotChannels.testkit.ts";

const workflowDepsAt = (
  baseDir: string,
  generation?: Partial<TextGeneration.TextGeneration["Service"]>,
) => {
  const nodeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const configLayer = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provideMerge(nodeLayer),
  );
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest().pipe(
    Layer.provideMerge(configLayer),
  );
  const sourceControlRegistryLayer = Layer.effect(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
    SourceControlProviderRegistry.makeWithProviders([]),
  ).pipe(
    Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
    Layer.provide(TestSourceControlHost.layer()),
    Layer.provide(settingsLayer),
    Layer.provide(configLayer),
    Layer.provide(nodeLayer),
  );
  const textGenerationLayer = TextGeneration.layer.pipe(
    Layer.provide(ProviderInstanceRegistry.layerEmpty),
    Layer.provide(sourceControlRegistryLayer),
    Layer.provide(ProviderInstallationGate.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(settingsLayer),
    Layer.provide(nodeLayer),
  );
  const mcpOAuthLayer = McpClientOAuth.layer.pipe(
    Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(configLayer))),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(nodeLayer),
  );
  return Layer.mergeAll(
    channelsAt(baseDir, {}, [], generation),
    textGenerationLayer,
    mcpOAuthLayer,
    ProviderInstanceRegistry.layerEmpty,
    nodeLayer,
  );
};

describe("BotWorkflows (Batch 3 Stream A)", () => {
  it.effect(
    "handles githubCatalog, githubOptions, githubHistory, githubRunLastEvent, builder persistence, and setSpot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wf-b3-" });
          const changedIds: Array<string | null> = [];

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);

            const customBuilderPrompts: string[] = [];
            const workflows = yield* makeBotWorkflows(
              channels.database,
              channels.service,
              channels.agentRoutines,
              channels.mailbox,
              channels.bots,
              () => idleDeliveryPort,
              () => Effect.void,
              (id) => {
                changedIds.push(id);
              },
              () => ({}),
              {
                githubApp: () => "openbot-app",
                githubApi: {
                  recentEvents: (repo: string, event: string) =>
                    Effect.succeed(
                      repo === "acme/web" && event === "issue.opened"
                        ? [
                            {
                              event: "issues",
                              body: {
                                action: "opened",
                                repository: { full_name: "acme/web" },
                                sender: { login: "alice" },
                                issue: {
                                  number: 42,
                                  title: "Fix sidebar layout",
                                  body: "Steps to reproduce",
                                  html_url: "https://github.com/acme/web/issues/42",
                                  user: { login: "alice" },
                                  labels: [{ name: "bug" }],
                                },
                              },
                            },
                          ]
                        : [],
                    ),
                } as never,
                github: {
                  catalog: () =>
                    Effect.succeed({
                      connected: true,
                      login: "octocat",
                      repositories: [
                        {
                          fullName: "acme/web",
                          private: true,
                          canWrite: true,
                          events: ["issue.opened", "pr.opened"],
                        },
                      ],
                    }),
                  options: (repo) =>
                    Effect.succeed(
                      repo === "acme/web"
                        ? { labels: ["bug", "urgent"], assignees: ["octocat", "alice"] }
                        : { labels: [], assignees: [] },
                    ),
                },
                runBuilderTurn: ({ graph, prompt }) =>
                  Effect.sync(() => {
                    customBuilderPrompts.push(prompt);
                    if (prompt.includes("apply-custom")) {
                      const nextGraph: OpenBotWorkflowGraph = {
                        ...graph,
                        nodes: [
                          ...graph.nodes,
                          {
                            id: "approval-1",
                            kind: "approval",
                            at: { x: 420, y: 120 },
                            fields: { question: "Ship to prod?" },
                          },
                        ],
                      };
                      return { reply: "Applied approval gate.", graph: nextGraph };
                    }
                    return { reply: "Analyzed graph." };
                  }),
                connectionOn: () => true,
                post: () => Effect.succeed({ posted: true as const }),
              },
            );
            const act = workflows.action(channels.webhooks);

            // 1. githubCatalog & githubOptions
            const catalog = yield* act({ _tag: "githubCatalog" });
            expect(catalog).toEqual({
              _tag: "githubCatalog",
              connected: true,
              login: "octocat",
              repositories: [
                {
                  fullName: "acme/web",
                  private: true,
                  canWrite: true,
                  events: ["issue.opened", "pr.opened"],
                },
              ],
            });
            const opts = yield* act({ _tag: "githubOptions", repo: "acme/web" });
            expect(opts).toEqual({
              _tag: "githubOptions",
              labels: ["bug", "urgent"],
              assignees: ["octocat", "alice"],
            });

            // 2. Create workflow with GitHub trigger + output node
            const created = yield* act({
              _tag: "create",
              title: "Issue triage",
              graph: {
                nodes: [
                  {
                    id: "gh-trig",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: {
                      trigger: "github",
                      repository: "acme/web",
                      event: "issue.opened",
                    },
                  },
                  {
                    id: "out-1",
                    kind: "output",
                    at: { x: 300, y: 0 },
                    fields: { target: "notify" },
                  },
                ],
                edges: [{ id: "e1", from: "gh-trig", to: "out-1", type: "text" }],
                strokes: [],
              },
            });
            expect(created._tag).toBe("created");
            if (created._tag !== "created") return;
            const workflowId = created.workflowId;

            // 3. githubRunLastEvent triggers run from recentEvents and githubHistory reports it
            const rerun = yield* act({
              _tag: "githubRunLastEvent",
              workflowId,
              nodeId: "gh-trig",
            });
            expect(rerun).toEqual({ _tag: "done" });

            const history = yield* act({ _tag: "githubHistory", workflowId, limit: 10 });
            expect(history._tag).toBe("githubHistory");
            if (history._tag === "githubHistory") {
              expect(history.events.length).toBeGreaterThanOrEqual(1);
              expect(history.events[0]?.runId).not.toBeNull();
            }

            // Missing event on unconfigured repo returns refused
            const noEventWf = yield* act({
              _tag: "create",
              title: "Empty GH",
              graph: {
                nodes: [
                  {
                    id: "gh-empty",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: {
                      trigger: "github",
                      repository: "acme/other",
                      event: "issue.opened",
                    },
                  },
                ],
                edges: [],
                strokes: [],
              },
            });
            if (noEventWf._tag === "created") {
              const noEventErr = yield* act({
                _tag: "githubRunLastEvent",
                workflowId: noEventWf.workflowId,
                nodeId: "gh-empty",
              }).pipe(Effect.flip);
              expect(noEventErr.reason).toBe("refused");
            }

            // 4. AI Builder: open -> send (applies graph revision) -> reopen -> reset
            const opened = yield* act({ _tag: "builderOpen", workflowId });
            expect(opened).toEqual({
              _tag: "builderState",
              workflowId,
              threadId: `workflow-builder:${workflowId}`,
              runtime: { provider: null, model: null, reasoningEffort: null },
              messages: [],
              running: false,
              error: null,
              conflict: false,
            });

            const afterSend = yield* act({
              _tag: "builderSend",
              workflowId,
              text: "Please apply-custom approval step",
            });
            expect(afterSend._tag).toBe("builderState");
            if (afterSend._tag === "builderState") {
              expect(afterSend.messages).toHaveLength(2);
              expect(afterSend.messages[0]?.role).toBe("user");
              expect(afterSend.messages[1]?.role).toBe("assistant");
              expect(afterSend.messages[1]?.text).toBe("Applied approval gate.");
              expect(afterSend.messages[1]?.appliedRevision).toBeGreaterThan(0);
            }
            expect(customBuilderPrompts).toEqual(["Please apply-custom approval step"]);
            const updatedDetail = yield* workflows.detail(workflowId);
            expect(updatedDetail.graph.nodes.some((n) => n.id === "approval-1")).toBe(true);

            const resetRes = yield* act({ _tag: "builderReset", workflowId });
            expect(resetRes).toEqual({
              _tag: "builderState",
              workflowId,
              threadId: `workflow-builder:${workflowId}`,
              runtime: { provider: null, model: null, reasoningEffort: null },
              messages: [],
              running: false,
              error: null,
              conflict: false,
            });

            // 5. setSpot tracks focus per client and clears when nodeId is null
            expect(
              yield* act({
                _tag: "setSpot",
                workflowId,
                nodeId: "out-1",
                clientId: "client-1",
              }),
            ).toEqual({ _tag: "done" });
            expect(workflows.spots(workflowId)).toEqual({ "client-1": "out-1" });

            expect(
              yield* act({
                _tag: "setSpot",
                workflowId,
                nodeId: null,
                clientId: "client-1",
              }),
            ).toEqual({ _tag: "done" });
            expect(workflows.spots(workflowId)).toEqual({});
            expect(changedIds).toContain(workflowId);
          }).pipe(Effect.scoped, Effect.provide(workflowDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "queues concurrent inbound message triggers in queue mode and drains them when earlier runs finish",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wf-queue-" });

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);

            const workflows = yield* makeBotWorkflows(
              channels.database,
              channels.service,
              channels.agentRoutines,
              channels.mailbox,
              channels.bots,
              () => idleDeliveryPort,
              () => Effect.void,
              () => {},
              () => ({}),
            );
            const act = workflows.action(channels.webhooks);

            // Create a message-triggered workflow that pauses at an approval gate so runs stay open.
            const created = yield* act({
              _tag: "create",
              title: "Queued Message Responder",
              graph: {
                nodes: [
                  {
                    id: "msg-trig",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: {
                      trigger: "message",
                      connectionId: "conn-slack",
                      placeId: "C-OPS",
                    },
                  },
                  {
                    id: "gate",
                    kind: "approval",
                    at: { x: 280, y: 0 },
                    fields: { question: "Approve alert?" },
                  },
                ],
                edges: [{ id: "e-msg", from: "msg-trig", to: "gate", type: "text" }],
                strokes: [],
              },
            });
            expect(created._tag).toBe("created");
            if (created._tag !== "created") return;
            const workflowId = created.workflowId;

            // Default concurrency is "skip": second message while busy is skipped.
            expect(
              yield* workflows.receiveMessage({
                connectionId: "conn-slack",
                platform: "slack",
                chatId: "C-OPS",
                senderName: "alice",
                text: "First alert",
                messageId: "m-1",
              }),
            ).toBe("started");
            expect(
              yield* workflows.receiveMessage({
                connectionId: "conn-slack",
                platform: "slack",
                chatId: "C-OPS",
                senderName: "bob",
                text: "Skipped while in skip mode",
                messageId: "m-skip",
              }),
            ).toBe("skipped");

            // Switch concurrency to "queue": subsequent messages are queued instead of dropped.
            expect(
              yield* act({
                _tag: "setConcurrency",
                workflowId,
                mode: "queue",
              }),
            ).toEqual({ _tag: "concurrency", concurrency: { mode: "queue" } });

            expect(
              yield* workflows.receiveMessage({
                connectionId: "conn-slack",
                platform: "slack",
                chatId: "C-OPS",
                senderName: "carol",
                text: "Second alert queued",
                messageId: "m-2",
              }),
            ).toBe("queued");
            expect(
              yield* workflows.receiveMessage({
                connectionId: "conn-slack",
                platform: "slack",
                chatId: "C-OPS",
                senderName: "dave",
                text: "Third alert queued",
                messageId: "m-3",
              }),
            ).toBe("queued");

            const queueBefore = yield* act({ _tag: "queue", workflowId, limit: 20 });
            expect(queueBefore._tag).toBe("queue");
            if (queueBefore._tag === "queue") {
              expect(queueBefore.page.total).toBe(2);
              expect(queueBefore.page.items.map((item) => item.item)).toEqual([
                "carol: Second alert queued",
                "dave: Third alert queued",
              ]);
            }

            // Approve run #1 -> finishes run #1 and automatically drains queued run #2!
            const runsPage1 = yield* workflows.runs(workflowId);
            const firstGateStep = runsPage1.runs[0]?.steps.find((s) => s.nodeId === "gate");
            expect(firstGateStep?.status).toBe("approval");
            yield* act({ _tag: "decide", stepId: firstGateStep!.id, approved: true });
            yield* workflows.sweep();

            const runsPage2 = yield* workflows.runs(workflowId);
            expect(runsPage2.runs).toHaveLength(2);
            const queueAfterDrain = yield* act({ _tag: "queue", workflowId, limit: 20 });
            expect(queueAfterDrain._tag).toBe("queue");
            if (queueAfterDrain._tag === "queue") {
              expect(queueAfterDrain.page.total).toBe(1);
              expect(queueAfterDrain.page.items[0]?.item).toBe("dave: Third alert queued");

              // When runBuilderTurn is unbound, builderSend fails explicitly instead of synthesizing nodes.
              const beforeUnbound = yield* workflows.detail(workflowId);
              const fbExit = yield* act({
                _tag: "builderSend",
                workflowId,
                text: "Add a condition branch to check status",
              }).pipe(Effect.exit);
              expect(fbExit._tag).toBe("Failure");
              if (fbExit._tag === "Failure") {
                const failure = Cause.squash(fbExit.cause);
                expect(failure).toMatchObject({
                  _tag: "OpenBotChannelError",
                  reason: "refused",
                });
              }
              const afterFb = yield* workflows.detail(workflowId);
              expect(afterFb.revision).toBe(beforeUnbound.revision);
              expect(afterFb.graph.nodes.find((n) => n.kind === "condition")).toBeUndefined();
            }
          }).pipe(Effect.scoped, Effect.provide(workflowDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "OpenBotChannels wires real textGeneration AI builder and GitHub self-trigger guard matches both [bot] and PAT logins",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wf-llm-" });
          const seenPrompts: string[] = [];

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);
            const act = channels.workflows.action(channels.webhooks);
            const created = yield* act({
              _tag: "create",
              title: "AI Built",
              graph: {
                nodes: [
                  {
                    id: "trig-1",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: { trigger: "manual" },
                  },
                ],
                edges: [],
                strokes: [],
              },
            });
            expect(created._tag).toBe("created");
            if (created._tag !== "created") return;

            const built = yield* act({
              _tag: "builderSend",
              workflowId: created.workflowId,
              text: "Add a condition and output step",
            });
            expect(built._tag).toBe("builderState");
            expect(seenPrompts.length).toBeGreaterThan(0);
            const detail = yield* channels.workflows.detail(created.workflowId);
            const cond = detail.graph.nodes.find((n) => n.kind === "condition");
            expect(cond?.fields.rule).toBe("Output contains urgent");
            expect(cond?.fields.check).toBeUndefined();

            // GitHub self-trigger guard: blocks both `octocat[bot]` and PAT user `octocat`.
            const ghWorkflows = yield* makeBotWorkflows(
              channels.database,
              channels.service,
              channels.agentRoutines,
              channels.mailbox,
              channels.bots,
              () => idleDeliveryPort,
              () => Effect.void,
              () => {},
              () => ({}),
              {
                connectionOn: () => true,
                post: () => Effect.succeed({ posted: true as const }),
                githubApp: () => "octocat",
              },
            );
            const ghAct = ghWorkflows.action(channels.webhooks);
            const ghWf = yield* ghAct({
              _tag: "create",
              title: "GH Self Guard",
              graph: {
                nodes: [
                  {
                    id: "gh-1",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: {
                      trigger: "github",
                      repository: "acme/web",
                      event: "issue.opened",
                    },
                  },
                  {
                    id: "out-1",
                    kind: "output",
                    at: { x: 240, y: 0 },
                    fields: { target: "notify" },
                  },
                ],
                edges: [{ id: "e1", from: "gh-1", to: "out-1", type: "text" }],
                strokes: [],
              },
            });
            expect(ghWf._tag).toBe("created");
            if (ghWf._tag !== "created") return;

            const makeEvent = (actor: string, deliveryId: string) => ({
              event: "issues",
              deliveryId,
              body: {
                action: "opened",
                repository: { full_name: "acme/web" },
                sender: { login: actor },
                issue: {
                  number: 1,
                  title: "Test",
                  html_url: "https://github.com/acme/web/issues/1",
                  body: "hello",
                },
              },
            });

            yield* ghWorkflows.runtime.receiveGitHub(makeEvent("octocat[bot]", "del-bot-1"));
            yield* ghWorkflows.runtime.receiveGitHub(makeEvent("octocat", "del-pat-2"));
            yield* ghWorkflows.runtime.receiveGitHub(makeEvent("octocat", "del-pat-3"));
            // 4th bot-caused event (PAT login `octocat`) hits GITHUB_CHAIN_RUNS (3) circuit breaker!
            yield* ghWorkflows.runtime.receiveGitHub(makeEvent("octocat", "del-pat-4"));
            expect((yield* ghWorkflows.runs(ghWf.workflowId)).runs).toHaveLength(3);

            // Human teammate event is NOT blocked by the bot chain circuit breaker.
            yield* ghWorkflows.runtime.receiveGitHub(makeEvent("teammate", "del-human-5"));
            expect((yield* ghWorkflows.runs(ghWf.workflowId)).runs).toHaveLength(4);
          }).pipe(
            Effect.scoped,
            Effect.provide(
              workflowDepsAt(baseDir, {
                generateTranscriptionPostProcessing: ({ prompt }) =>
                  Effect.sync(() => {
                    seenPrompts.push(prompt);
                    return {
                      transcription: JSON.stringify({
                        reply: "Added condition and notification.",
                        graph: {
                          nodes: [
                            {
                              id: "trig-1",
                              kind: "trigger",
                              at: { x: 0, y: 0 },
                              fields: { trigger: "manual" },
                            },
                            {
                              id: "cond-1",
                              kind: "condition",
                              at: { x: 240, y: 0 },
                              fields: { check: "Output contains urgent" },
                            },
                            {
                              id: "out-1",
                              kind: "output",
                              at: { x: 480, y: 0 },
                              fields: { target: "notify" },
                            },
                          ],
                          edges: [
                            { id: "e1", from: "trig-1", to: "cond-1", type: "text" },
                            { id: "e2", from: "cond-1", to: "out-1", type: "yes" },
                          ],
                          strokes: [],
                        },
                      }),
                    };
                  }),
              }),
            ),
          );
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "persists builder runtime/attachments, surfaces saveGraph conflicts, expires/clears cursor spots, and bridges openbot credit media",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-workflows-m4-" });

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);

            let shouldRaceEdit = false;
            let raceSave:
              | ((workflowId: string, graph: OpenBotWorkflowGraph) => Effect.Effect<void>)
              | null = null;
            const workflows = yield* makeBotWorkflows(
              channels.database,
              channels.service,
              channels.agentRoutines,
              channels.mailbox,
              channels.bots,
              () => idleDeliveryPort,
              () => Effect.void,
              () => {},
              () => ({}),
              {
                githubApp: () => null,
                connectionOn: () => false,
                post: () => Effect.succeed({ posted: true as const }),
                runBuilderTurn: (input) =>
                  Effect.gen(function* () {
                    if (shouldRaceEdit && raceSave) {
                      yield* raceSave(input.workflowId, input.graph);
                    }
                    return {
                      reply: "Updated the workflow.",
                      graph: {
                        ...input.graph,
                        nodes: [
                          ...input.graph.nodes,
                          {
                            id: "out-builder",
                            kind: "output",
                            at: { x: 480, y: 0 },
                            fields: { target: "notify" },
                          },
                        ],
                        edges: [{ id: "e-bld", from: "trig-1", to: "out-builder", type: "text" }],
                      },
                    };
                  }),
              },
            );
            const act = workflows.action(channels.webhooks);
            raceSave = (workflowId, graph) =>
              Effect.gen(function* () {
                const latest = yield* workflows.detail(workflowId);
                yield* act({
                  _tag: "save",
                  workflowId,
                  baseRevision: latest.revision,
                  graph: {
                    ...graph,
                    nodes: [
                      ...graph.nodes,
                      {
                        id: "out-concurrent",
                        kind: "output",
                        at: { x: 240, y: 0 },
                        fields: { target: "notify" },
                      },
                    ],
                    edges: [{ id: "e-conc", from: "trig-1", to: "out-concurrent", type: "text" }],
                  },
                });
              }).pipe(Effect.ignore);

            const created = yield* act({
              _tag: "create",
              title: "Builder Conflict & Presence",
              graph: {
                nodes: [
                  {
                    id: "trig-1",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: { trigger: "manual" },
                  },
                ],
                edges: [],
                strokes: [],
              },
            });
            expect(created._tag).toBe("created");
            if (created._tag !== "created") return;
            const wfId = created.workflowId;

            // 1. Builder runtime persists and builderSend records attachmentDraftIds.
            const runtimeState = yield* act({
              _tag: "builderRuntime",
              workflowId: wfId,
              provider: "claudeAgent",
              model: "claude-sonnet-4-6",
              reasoningEffort: "high",
            });
            expect(runtimeState._tag).toBe("builderState");
            if (runtimeState._tag === "builderState") {
              expect(runtimeState.runtime).toEqual({
                provider: "claudeAgent",
                model: "claude-sonnet-4-6",
                reasoningEffort: "high",
              });
            }

            // 2. Concurrent edit conflict must be surfaced (never falsely reply "Updated the workflow.").
            shouldRaceEdit = true;
            const conflictState = yield* act({
              _tag: "builderSend",
              workflowId: wfId,
              text: "Add a builder note",
              attachmentDraftIds: ["draft-1"],
            });
            expect(conflictState._tag).toBe("builderState");
            if (conflictState._tag === "builderState") {
              expect(conflictState.conflict).toBe(true);
              expect(conflictState.error).toContain("concurrently");
              expect(conflictState.messages[0]?.attachmentDraftIds).toEqual(["draft-1"]);
              const assistantMsg = conflictState.messages.at(-1);
              expect(assistantMsg?.appliedRevision).toBeNull();
              expect(assistantMsg?.text).not.toBe("Updated the workflow.");
              expect(assistantMsg?.text).toContain("concurrently");
            }

            // 3. setSpot cursor coordinates, TTL expiry, and disconnect cleanup.
            yield* act(
              {
                _tag: "setSpot",
                workflowId: wfId,
                nodeId: "trig-1",
                clientId: "client-a",
                x: 120,
                y: 240,
              },
              { memberId: "member-a" },
            );
            yield* act(
              {
                _tag: "setSpot",
                workflowId: wfId,
                nodeId: null,
                clientId: "client-b",
                x: 320,
                y: 480,
              },
              { memberId: "member-b" },
            );
            expect(workflows.spotDetails(wfId)).toEqual([
              expect.objectContaining({
                clientId: "client-a",
                nodeId: "trig-1",
                x: 120,
                y: 240,
                memberId: "member-a",
              }),
              expect.objectContaining({
                clientId: "client-b",
                nodeId: null,
                x: 320,
                y: 480,
                memberId: "member-b",
              }),
            ]);
            workflows.clearClientSpots("client-a");
            expect(workflows.spotDetails(wfId).map((s) => s.clientId)).toEqual(["client-b"]);

            // Spot expires after 45s TTL.
            yield* TestClock.adjust("46 seconds");
            expect(workflows.spotDetails(wfId)).toEqual([]);

            // 4. WorkflowServices bridges provider === "openbot" credit media.
            const services = yield* makeWorkflowServices(channels.mailbox, () => ({}), {
              available: () => true,
              catalog: () =>
                Effect.succeed({
                  models: [
                    {
                      id: "openbot-flux",
                      provider: "openbot",
                      providerModel: "flux",
                      name: "OpenBot Flux",
                      maker: "OpenBot",
                      kinds: ["image"],
                      aspects: ["1:1"],
                      durations: [],
                      resolutions: ["1K"],
                      transparent: false,
                    },
                  ],
                }),
              credits: () => Effect.succeed({ available: 42, quota: 100 }),
              price: () => Effect.succeed({ credits: 2 }),
              generate: () => Effect.succeed("att-credit-1"),
            });
            const providers = services.ports.mediaProviders();
            expect(providers.openbot).toBe(true);
            const catalog = yield* services.ports.mediaCatalog("openbot");
            expect(catalog.models[0]?.id).toBe("openbot-flux");
            const credits = yield* services.ports.mediaCredits("openbot");
            expect(credits.openbot).toEqual({ available: 42, quota: 100 });
            expect(
              yield* services.ports.mediaPrice({
                kind: "image",
                model: "openbot-flux",
                aspect: "1:1",
                duration: 0,
                resolution: "1K",
                transparent: false,
              }),
            ).toEqual({ credits: 2 });
            expect(
              yield* services.ports.generateMedia({
                jobId: "job-credit-1",
                earlierJobIds: [],
                provider: "openbot",
                account: null,
                kind: "image",
                model: "openbot-flux",
                catalogId: "flux",
                prompt: "A red circle",
                images: [],
                voice: null,
                specs: {
                  aspect: "1:1",
                  size: { width: 1024, height: 1024 },
                  duration: 0,
                  resolution: "1K",
                  transparent: false,
                  options: [],
                },
              }),
            ).toBe("att-credit-1");
          }).pipe(Effect.scoped, Effect.provide(workflowDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "builderStop interrupts active turn, prevents late graph mutation, and setSpot proactively emits expiry",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-wf-stop-" });
          const changedIds: Array<string | null> = [];

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);

            const turnStarted = yield* Deferred.make<void>();
            const late = {
              resolve: null as
                | ((value: { reply: string; graph?: OpenBotWorkflowGraph }) => void)
                | null,
            };
            let interrupted = false;

            const workflows = yield* makeBotWorkflows(
              channels.database,
              channels.service,
              channels.agentRoutines,
              channels.mailbox,
              channels.bots,
              () => idleDeliveryPort,
              () => Effect.void,
              (id) => {
                changedIds.push(id);
              },
              () => ({}),
              {
                githubApp: () => null,
                connectionOn: () => false,
                post: () => Effect.succeed({ posted: true as const }),
                runBuilderTurn: ({ graph }) =>
                  Effect.gen(function* () {
                    yield* Deferred.succeed(turnStarted, undefined);
                    return yield* Effect.promise(
                      (signal) =>
                        new Promise<{ reply: string; graph?: OpenBotWorkflowGraph }>((resolve) => {
                          signal.addEventListener("abort", () => {
                            interrupted = true;
                          });
                          late.resolve = (value) =>
                            resolve({
                              ...value,
                              graph: {
                                ...graph,
                                nodes: [
                                  ...graph.nodes,
                                  {
                                    id: "late-node",
                                    kind: "output",
                                    at: { x: 420, y: 120 },
                                    fields: { target: "notify" },
                                  },
                                ],
                              },
                            });
                        }),
                    );
                  }),
              },
            );
            const act = workflows.action(channels.webhooks);

            const created = yield* act({
              _tag: "create",
              title: "Builder Stop & Spot Timer",
              graph: {
                nodes: [
                  {
                    id: "trig-1",
                    kind: "trigger",
                    at: { x: 0, y: 0 },
                    fields: { trigger: "manual" },
                  },
                ],
                edges: [],
                strokes: [],
              },
            });
            expect(created._tag).toBe("created");
            if (created._tag !== "created") return;
            const wfId = created.workflowId;

            const sendFiber = yield* Effect.forkChild(
              act({
                _tag: "builderSend",
                workflowId: wfId,
                text: "Add late output node",
              }),
            );
            yield* Deferred.await(turnStarted);

            const runningState = yield* act({ _tag: "builderOpen", workflowId: wfId });
            expect(runningState._tag).toBe("builderState");
            if (runningState._tag === "builderState") {
              expect(runningState.running).toBe(true);
            }

            const stoppedState = yield* act({ _tag: "builderStop", workflowId: wfId });
            expect(stoppedState._tag).toBe("builderState");
            if (stoppedState._tag === "builderState") {
              expect(stoppedState.running).toBe(false);
              expect(stoppedState.messages).toHaveLength(1);
            }
            expect(interrupted).toBe(true);

            // Simulate late completion after stop: must NOT mutate saved workflow or append assistant message.
            late.resolve?.({ reply: "Late reply should be ignored" });
            yield* Fiber.await(sendFiber);

            const afterLateDetail = yield* workflows.detail(wfId);
            expect(afterLateDetail.graph.nodes.some((node) => node.id === "late-node")).toBe(false);
            const afterLateBuilder = yield* act({ _tag: "builderOpen", workflowId: wfId });
            expect(afterLateBuilder._tag).toBe("builderState");
            if (afterLateBuilder._tag === "builderState") {
              expect(afterLateBuilder.running).toBe(false);
              expect(afterLateBuilder.messages).toHaveLength(1);
            }

            // Proactive setSpot TTL expiry emits changed(wfId) automatically without polling.
            yield* act(
              {
                _tag: "setSpot",
                workflowId: wfId,
                nodeId: "trig-1",
                clientId: "ghost-peer",
                x: 100,
                y: 200,
              },
              { memberId: "member-ghost" },
            );
            const changesBeforeExpiry = changedIds.filter((id) => id === wfId).length;

            // Refresh at 30s overrides timer so spot is still alive at 45s.
            yield* TestClock.adjust("30 seconds");
            yield* act(
              {
                _tag: "setSpot",
                workflowId: wfId,
                nodeId: "trig-1",
                clientId: "ghost-peer",
                x: 140,
                y: 260,
              },
              { memberId: "member-ghost" },
            );
            const changesAfterRefresh = changedIds.filter((id) => id === wfId).length;
            expect(changesAfterRefresh).toBeGreaterThan(changesBeforeExpiry);

            yield* TestClock.adjust("20 seconds");
            expect(workflows.spotDetails(wfId)).toHaveLength(1);

            // At 30s + 20s + 25s = 45s since refresh, proactive timer prunes and emits changed(wfId).
            yield* TestClock.adjust("25 seconds");
            const changesAfterExpiry = changedIds.filter((id) => id === wfId).length;
            expect(changesAfterExpiry).toBeGreaterThan(changesAfterRefresh);
            expect(workflows.spotDetails(wfId)).toEqual([]);
          }).pipe(Effect.scoped, Effect.provide(workflowDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
