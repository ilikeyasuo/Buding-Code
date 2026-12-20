import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { OpenBotWorkflowGraph } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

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
              messages: [],
              running: false,
              error: null,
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
              messages: [],
              running: false,
              error: null,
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

              // Built-in fallback builder works when no custom runBuilderTurn is provided
              // and emits valid condition.fields.rule (never fields.check).
              const fb = yield* act({
                _tag: "builderSend",
                workflowId,
                text: "Add a condition branch to check status",
              });
              expect(fb._tag).toBe("builderState");
              if (fb._tag === "builderState") {
                expect(fb.messages.at(-1)?.appliedRevision).not.toBeNull();
              }
              const afterFb = yield* workflows.detail(workflowId);
              const conditionNode = afterFb.graph.nodes.find((n) => n.kind === "condition");
              expect(conditionNode).toBeDefined();
              expect(typeof conditionNode?.fields.rule).toBe("string");
              expect(conditionNode?.fields.check).toBeUndefined();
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
});
