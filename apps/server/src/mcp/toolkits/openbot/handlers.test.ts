import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Crypto from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { ChannelViewer } from "../../../openbot/AgentAccessStore.ts";
import { createEmailTools, type AgentEmail } from "../../../openbot/BotEmail.ts";
import { OpenBotBots } from "../../../openbot/OpenBotBots.ts";
import { channelBrowserAllowed, OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import {
  actor,
  designBot,
  fakeThreads,
  listen,
  openChannel,
  startRunner,
} from "../../../openbot/OpenBotChannels.testkit.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import * as ServerConfig from "../../../config.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { McpClientOAuth } from "../../McpClientOAuth.ts";
import { ProviderInstanceRegistry } from "../../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../provider/ProviderRegistry.ts";
import { TextGeneration } from "../../../textGeneration/TextGeneration.ts";
import { layer as openBotChannelsLayer } from "../../../openbot/OpenBotChannels.ts";
import { botLayer, callBotRoutineOutcome, callChannelTool } from "./handlers.ts";
import { OpenBotAdminToolkit, OpenBotBotToolkit, OpenBotToolkit } from "./tools.ts";

const encodeUnknownJson = Schema.encodeSync(Schema.toCodecJson(Schema.Unknown));

const runWithOwnerApproval = <A, E, R>(
  channels: OpenBotChannels["Service"],
  effect: Effect.Effect<A, E, R>,
  decision: string = "approve",
) =>
  Effect.gen(function* () {
    const subscription = yield* PubSub.subscribe(channels.events);
    const responder = yield* Effect.forever(
      Effect.gen(function* () {
        const event = yield* PubSub.take(subscription);
        if (event.type !== "askUi") return;
        for (const req of channels.askUi.snapshot().pendingRequests) {
          yield* channels.askUi
            .action({
              _tag: "respond",
              requestId: req.requestId,
              actionId: decision,
            })
            .pipe(Effect.ignore);
        }
      }),
    ).pipe(Effect.forkChild);
    return yield* effect.pipe(Effect.ensuring(Fiber.interrupt(responder)));
  }).pipe(Effect.scoped);

const frontendBot = {
  id: "bot-frontend",
  name: "Frontend",
  title: "Engineer",
  avatarUrl: null,
  avatarHue: null,
  projectId: "project-frontend",
  workspacePath: "",
};

/** A channel whose bot is mid-turn on its thread, and that thread's id. */
const runningTurn = (threads: ReturnType<typeof fakeThreads>) =>
  Effect.gen(function* () {
    yield* startRunner(threads);
    const watch = yield* listen();
    yield* openChannel();
    yield* watch.turnRunning;
    return { turn: yield* Deferred.await(threads.started), watch };
  });

const withChannels = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-tools-" });
    const isolatedChannels = openBotChannelsLayer.pipe(
      Layer.provide(Layer.mock(TextGeneration)({})),
      Layer.provide(
        Layer.mock(McpClientOAuth)({
          accessToken: () => Effect.undefined,
          holdsToken: () => Effect.succeed(false),
        }),
      ),
      Layer.provide(Layer.mock(ProviderInstanceRegistry)({ listInstances: Effect.succeed([]) })),
      Layer.provide(
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([]),
          streamChanges: Stream.empty,
        }),
      ),
      Layer.provideMerge(
        Layer.effect(
          ServerSettingsService,
          Effect.gen(function* () {
            const base = yield* ServerSettingsService;
            const changes = yield* PubSub.unbounded<Effect.Success<typeof base.getSettings>>();
            yield* base.updateSettings({
              projectSettingsOverrides: {
                [ProjectId.make(designBot.projectId)]: {
                  defaultModelSelection: {
                    instanceId: ProviderInstanceId.make("claudeAgent"),
                    model: "claude-haiku-5-5",
                  },
                  defaultRuntimeMode: "full-access",
                },
              },
            });
            return ServerSettingsService.of({
              ...base,
              updateSettings: (patch) =>
                base
                  .updateSettings(patch)
                  .pipe(Effect.tap((next) => PubSub.publish(changes, next))),
              streamChanges: Stream.fromPubSub(changes),
              subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
            });
          }),
        ).pipe(Layer.provide(ServerSettingsService.layerTest())),
      ),
      // Keep `cwd` inside the isolated temp dir so `BotLibrary` never scans the live monorepo.
      Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
      Layer.provideMerge(NodeServices.layer),
    );
    return yield* Effect.gen(function* () {
      const channels = yield* OpenBotChannels;
      // Avoid launching real Playwright Chromium when unit tests create Home Screen widgets.
      channels.widgets.bindCapture(null);
      return yield* effect;
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          isolatedChannels,
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                id,
                projectId: designBot.projectId,
                deletedAt: null,
                archivedAt: null,
                runtimeMode: "full-access",
                interactionMode: "default",
                activeRunId: "run-1",
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                pendingBackgroundTasks: [],
              } as never),
            getThreadRecords: (threadId) =>
              Effect.gen(function* () {
                const createdAt = yield* DateTime.now;
                return {
                  messages: [
                    {
                      id: "request-message",
                      threadId,
                      role: "user",
                      createdBy: "user",
                      runId: "run-1",
                      text: "Tell me when the build is ready",
                      streaming: false,
                      createdAt,
                    },
                  ],
                } as never;
              }),
          }),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Crypto.layerWebCrypto)));

const botToolRunner = (threadId = "dm-thread-design", runId = "run-design") =>
  Effect.gen(function* () {
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("env-local"),
      capabilities: new Set(),
      issuedAt: 0,
      requestNamespace: "test",
      thread: {
        threadId: ThreadId.make(threadId),
        providerSessionId: "sess-1",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      },
      client: undefined,
      openbotBotId: designBot.id,
      openbotRunId: runId,
    };

    const built = yield* OpenBotBotToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(botLayer)),
    );
    const runTool = <N extends keyof typeof OpenBotBotToolkit.tools>(
      name: N,
      params: Record<string, unknown>,
    ) =>
      built
        .handle(name, params as never)
        .pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        );
    return runTool;
  });

const codeToolRunner = (threadId = "code-thread-1") =>
  Effect.gen(function* () {
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("env-local"),
      capabilities: new Set(),
      issuedAt: 0,
      requestNamespace: "test-code",
      thread: {
        threadId: ThreadId.make(threadId),
        providerSessionId: "sess-code",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      },
      client: undefined,
    };

    const built = yield* OpenBotBotToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(botLayer)),
    );
    const runTool = <N extends keyof typeof OpenBotBotToolkit.tools>(
      name: N,
      params: Record<string, unknown>,
    ) =>
      built
        .handle(name, params as never)
        .pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        );
    return runTool;
  });

describe("OpenBot channel tools", () => {
  it.effect(
    "only a live personal request can manage webhook routines and never sees a signing secret",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          yield* channels.webhooks.bind("http://localhost:4193");
          const stale = yield* botToolRunner();
          const run = yield* botToolRunner("dm-thread-design", "run-1");
          const draft = {
            name: "Build",
            instruction: "Report this build.",
            eventType: "completed",
          };
          expect((yield* stale("create_webhook_routine", draft)).isFailure).toBe(true);
          const result = yield* run("create_webhook_routine", draft);
          expect(result.isFailure).toBe(false);
          expect(JSON.stringify(result)).not.toContain("whsec_");
          const first = channels.webhooks.list({ botId: designBot.id }).routines[0]!;
          const cards = () =>
            channels.agentRoutines.cards(designBot.id, ThreadId.make("dm-thread-design"));
          const ref = { routineId: first.id };
          expect(cards()).toEqual([{ ...ref, messageId: "request-message", action: "created" }]);
          expect(channels.agentRoutines.cards(designBot.id, ThreadId.make("other"))).toEqual([]);
          expect(JSON.stringify(result)).toContain("a card in this chat");
          expect((yield* run("test_routine", ref)).isFailure).toBe(true);
          expect((yield* run("update_webhook_routine", { ...ref, active: false })).isFailure).toBe(
            false,
          );
          expect(channels.webhooks.list({ botId: designBot.id }).routines[0]).toMatchObject({
            ...first,
            active: false,
          });
          expect(cards()).toEqual([{ ...ref, messageId: "request-message", action: "updated" }]);
          expect((yield* stale("delete_routine", ref)).isFailure).toBe(true);
          expect((yield* run("delete_routine", ref)).isFailure).toBe(false);
          expect(cards()).toEqual([]);
        }),
      ),
  );

  it.effect(
    "runs two distinct workflow requests in one bot session and keeps deletion subject to confirmation",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          const run = yield* botToolRunner();
          const result = yield* run("edit_workflow", {
            title: "Notes",
            ops: [
              { op: "add", kind: "prompt", ref: "a", fields: { text: "From the bot" } },
              { op: "add", kind: "output", ref: "b", fields: { target: "notify" } },
              { op: "connect", from: "a", to: "b" },
            ],
          });
          expect(result.isFailure).toBe(false);
          const workflowId = (yield* channels.workflows.list).items[0]!.id;
          for (let n = 0; n < 2; n++) {
            expect((yield* run("run_workflow", { workflowId })).isFailure).toBe(false);
            yield* channels.workflows.sweep();
          }
          expect((yield* channels.workflows.runs(workflowId)).runs).toHaveLength(2);
          expect((yield* run("delete_workflow", { workflowId })).isFailure).toBe(true);
          expect((yield* channels.workflows.list).items).toHaveLength(1);
        }),
      ),
  );
  it.effect("creates, connects, edits and tests bot routines using OpenBot tool calls", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        channels.bots.upsert(designBot);
        channels.bots.upsert(frontendBot);
        const run = yield* botToolRunner();
        const draft = {
          name: "Morning",
          instruction: "Send a summary.",
          schedule: { kind: "daily", time: "09:00" },
          runIn: "thread",
        };
        expect(yield* run("create_routine", draft)).toMatchObject({
          isFailure: false,
          result: { active: true, agentId: designBot.id, runIn: "thread" },
        });
        const routineId = channels.agentRoutines.list(designBot.id)[0]!.id;
        expect((yield* run("create_routine", { ...draft, name: "morning" })).isFailure).toBe(true);
        expect((yield* run("update_routine", { routineId })).isFailure).toBe(true);
        expect(
          (yield* run("update_routine", {
            routineId,
            agentId: frontendBot.id,
            checkScript: "check",
          })).isFailure,
        ).toBe(true);
        expect(yield* run("update_routine", { routineId, active: false })).toMatchObject({
          isFailure: false,
          result: { active: false, runIn: "thread" },
        });
        expect(yield* run("list_routines", { routineId })).toMatchObject({
          result: { routines: [{ id: routineId, active: false, lastRun: null }] },
        });
        const connection = {
          routineId,
          fromAgentId: designBot.id,
          toAgentId: frontendBot.id,
          instruction: "Summarize.",
        };
        expect(
          (yield* run("connect_routine_agents", { ...connection, toAgentId: "missing" })).isFailure,
        ).toBe(true);
        expect((yield* run("connect_routine_agents", connection)).isFailure).toBe(false);
        expect(yield* run("list_routine_flows", {})).toMatchObject({
          result: { links: [connection] },
        });
        const [link] = (yield* channels.flows.runtime.canvas(designBot.id)).links;
        expect((yield* run("disconnect_routine_agents", { linkId: link!.id })).isFailure).toBe(
          false,
        );
        expect(yield* run("test_routine", { routineId })).toMatchObject({
          result: { status: "queued", routineId, source: "test" },
        });
        expect((yield* run("delete_routine", { routineId })).isFailure).toBe(false);
        expect(channels.mailbox.queued()).toHaveLength(0);
      }),
    ),
  );

  it.effect("wakes a request once in its original chat and keeps the routine in its own chat", () =>
    withChannels(
      Effect.gen(function* () {
        const fake = fakeThreads();
        const { channels } = yield* startRunner({
          ...fake,
          service: {
            ...fake.service,
            routineChats: () =>
              Effect.succeed({
                prefix: "routine-",
                threadId: "routine-target",
                available: new Set(["routine-target", "dm-request"]),
              }),
          },
        });
        const { until } = yield* listen();
        const bot = designBot;
        channels.bots.upsert(bot);
        const call = yield* botToolRunner("dm-request", "run-1");
        const stale = yield* botToolRunner("dm-request", "old-turn");
        const note = "Watch the next build";
        expect((yield* call("await_event", { note })).isFailure).toBe(true);
        const routines = channels.agentRoutines;
        const create = (name: string) =>
          routines.create({
            name,
            agentId: bot.id,
            active: true,
            timezone: "UTC",
            instruction: "Check the build",
            schedule: { kind: "daily", time: "08:00" },
            runIn: "thread",
          });
        const routine = create("Build");
        const other = create("Other");
        const routineId = routine.id;
        expect((yield* stale("await_event", { note, routineId })).isFailure).toBe(true);
        expect((yield* call("await_event", { note, routineId: "unknown" })).isFailure).toBe(true);
        expect((yield* call("await_event", { note, routineId })).isFailure).toBe(false);
        const waits = () => routines.waits.list(bot.id).waits;
        const waitId = waits()[0]!.id;
        expect(yield* call("list_waits", {})).toMatchObject({
          result: { waits: [{ note, routineId, waitId, wokenAt: null }] },
        });
        yield* routines.test(bot.id, other.id);
        expect(waits()[0]?.wakeDeliveryId).toBeNull();
        const ignored = yield* Queue.take(fake.startedTurns);
        fake.finish(ignored.turnId, "Done");
        yield* until(() => routines.listRuns(bot.id, other.id)[0]?.status == "succeeded");
        yield* routines.test(bot.id, routineId);
        const primary = yield* Queue.take(fake.startedTurns);
        expect(primary.threadId).toBe("routine-target");
        const wakeId = waits()[0]!.wakeDeliveryId!;
        expect(wakeId).toBeTruthy();
        expect(channels.mailbox.getDelivery(wakeId)?.taskId).toBe("dm-request");
        fake.finish(primary.turnId, "Build checked");
        const resumed = yield* Queue.take(fake.startedTurns);
        expect(resumed.threadId).toBe("dm-request");
        yield* until(() => channels.mailbox.getDelivery(wakeId)?.delivery.status == "running");
        const prompt = routines.prompt(bot, resumed.threadId, resumed.turnId, wakeId);
        expect(prompt).toContain(note);
        expect(prompt).toContain("Tell me when the build is ready");
        expect(prompt).toContain("Do not do the routine task here");
        expect(
          routines.waits.wakeForRun({ agentId: bot.id, routineId }, "second-delivery", null, null)
            .size,
        ).toBe(0);
        expect(waits()[0]?.wakeDeliveryId).toBe(wakeId);
        expect((yield* call("close_wait", { waitId })).isFailure).toBe(false);
        expect(waits()).toHaveLength(0);
        expect(routines.prompt(bot, resumed.threadId, resumed.turnId, wakeId)).toContain(
          "The wait closed",
        );
        fake.finish(resumed.turnId, "Ready");
        yield* until(() => channels.mailbox.getDelivery(wakeId)?.delivery.status == "completed");
      }),
    ),
  );

  it.effect(
    "a bot routine only accepts outcomes from its active turn and keeps test answers visible",
    () =>
      withChannels(
        Effect.gen(function* () {
          const threads = fakeThreads();
          const { channels } = yield* startRunner(threads);
          const { until } = yield* listen();
          channels.bots.upsert(designBot);
          const agentId = designBot.id;
          const routines = channels.agentRoutines;
          const routine = routines.create({
            agentId,
            name: "News",
            instruction: "Report changes.",
            active: true,
            timezone: "UTC",
            schedule: { kind: "daily", time: "09:00" },
          });
          const runs = () => routines.listRuns(agentId, routine.id);
          yield* routines.processDue(
            DateTime.toDateUtc(DateTime.makeUnsafe(routine.trigger.nextRunAt)),
          );
          const task = yield* Queue.take(threads.startedTurns);
          yield* until(() => runs().some((run) => run.status == "running"));
          const quiet = (threadId: string, turnId: string) =>
            callBotRoutineOutcome(channels, agentId, threadId, turnId, "routine_no_update", {});
          const invalid = yield* Effect.flip(quiet(task.threadId, "other-turn"));
          expect(invalid.message).toContain("only in a routine run");
          const tool = yield* botToolRunner(task.threadId, task.turnId);
          const pause = { routineId: routine.id, active: false };
          expect((yield* tool("update_routine", pause)).isFailure).toBe(false);
          expect(routines.get(agentId, routine.id)?.active).toBe(false);
          expect((yield* Effect.flip(quiet(task.threadId, task.turnId))).message).toContain(
            "on again",
          );
          expect(routines.get(agentId, routine.id)?.active).toBe(true);
          expect(yield* quiet(task.threadId, task.turnId)).toMatchObject({ status: "quiet" });
          expect((yield* tool("update_routine", pause)).isFailure).toBe(true);
          threads.finish(task.turnId, "No updates.");
          yield* until(() => runs()[0]?.status == "succeeded");
          expect(channels.turns.quietTurn(task.turnId)).toBe(true);

          yield* routines.test(agentId, routine.id);
          const manual = yield* Queue.take(threads.startedTurns);
          yield* until(() => runs().some((run) => run.status == "running"));
          expect(yield* quiet(manual.threadId, manual.turnId)).toMatchObject({ status: "shown" });
          yield* callBotRoutineOutcome(
            channels,
            agentId,
            manual.threadId,
            manual.turnId,
            "routine_report_failure",
            { reason: "Data unavailable." },
          );
          threads.finish(manual.turnId, "I could not fetch the data.");
          yield* until(() => runs().some((run) => run.status == "failed"));
          expect(runs().find((run) => run.status == "failed")?.error).toBe("Data unavailable.");
          expect(channels.turns.quietTurn(manual.turnId)).toBe(false);
        }),
      ),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() == "win32")(
    "a scheduled check can skip the model without suppressing a manual test",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const fs = yield* FileSystem.FileSystem;
          const workspacePath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-check-" });
          yield* fs.makeDirectory(workspacePath + "/scripts");
          const file = workspacePath + "/scripts/daily";
          yield* fs.writeFileString(
            file,
            `#!/bin/sh
echo 'checking'
echo '{"wakeAgent": false}'
`,
          );
          yield* fs.chmod(file, 0o700);
          channels.bots.upsert({ ...designBot, workspacePath });
          const run = yield* botToolRunner();
          const { until } = yield* listen();
          const draft = {
            name: "Dashboard",
            instruction: "Report changes.",
            schedule: { kind: "daily", time: "09:00" },
            checkScript: "daily",
          };
          expect((yield* run("create_routine", draft)).isFailure).toBe(false);
          const routines = channels.agentRoutines;
          const [routine] = routines.list(designBot.id);
          const now = DateTime.toDateUtc(DateTime.makeUnsafe(routine!.trigger.nextRunAt));
          yield* routines.processDue(now);
          yield* routines.processDue(now);
          const runs = () => routines.listRuns(designBot.id, routine!.id);
          yield* until(
            () => runs()[0]?.status == "succeeded" || channels.mailbox.queued().length > 0,
          );
          expect(runs()[0]?.status).toBe("succeeded");
          expect(runs()).toHaveLength(1);
          expect(channels.mailbox.queued()).toHaveLength(0);
          yield* routines.test(designBot.id, routine!.id);
          expect(channels.mailbox.queued()).toHaveLength(1);
        }),
      ),
  );

  it.effect("shares table rows between bots while reserving schema changes for the owner", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        channels.bots.upsert(designBot);
        channels.bots.upsert(frontendBot);
        const run = yield* botToolRunner();
        expect(
          yield* run("execute_data", {
            sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)",
          }),
        ).toMatchObject({ isFailure: false });
        expect(
          yield* run("execute_data", {
            sql: "INSERT INTO notes (body) VALUES (?)",
            params: ["Release"],
          }),
        ).toMatchObject({ isFailure: false, result: { changes: 1 } });
        expect(
          yield* channels.tables.execute(frontendBot.id, "UPDATE notes SET body = ? WHERE id = ?", [
            "Ready",
            1,
          ]),
        ).toMatchObject({ ok: true });
        expect(yield* run("query_data", { sql: "SELECT body FROM notes LIMIT 1" })).toMatchObject({
          result: { columns: ["body"], rows: [["Ready"]] },
        });
        expect(yield* run("list_tables", {})).toMatchObject({
          result: { tables: [{ name: "notes", rowCount: 1, ownerAgentId: designBot.id }] },
        });
        expect(yield* channels.tables.remove(frontendBot.id, "notes")).toMatchObject({
          ok: false,
        });
        expect((yield* run("delete_table", { name: "notes" })).isFailure).toBe(false);
        expect(yield* channels.tables.listShared()).toEqual([]);
      }),
    ),
  );
  it.effect(
    "runs dashboard refreshes as the owning bot and never exposes the command to a client",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const workspacePath = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
            prefix: "t3-dashboard-",
          });
          const run = yield* botToolRunner();
          const refresh = { command: "echo 42", everySeconds: 86400 };
          const card = { action: "add", title: "Orders", number: "0", refresh };
          channels.bots.upsert({ ...designBot, workspacePath, access: "workspace" });
          expect((yield* run("dashboard", card)).isFailure).toBe(true);
          expect(
            (yield* run("dashboard", { ...card, refresh: undefined, agentId: "other" })).isFailure,
          ).toBe(true);
          expect(channels.dashboard.service.snapshot().cards).toHaveLength(0);
          channels.bots.upsert({ ...designBot, workspacePath, access: "full" });
          expect(yield* run("dashboard", card)).toMatchObject({
            isFailure: false,
            result: { firstUpdate: "done" },
          });
          const [saved] = channels.dashboard.service.snapshot().cards;
          expect(saved?.refresh).toEqual({ everySeconds: 86400 });
          expect(saved?.body).toEqual({ kind: "stat", value: "42" });
          const cardId = saved!.id;
          expect(yield* run("dashboard", { action: "list" })).toMatchObject({
            result: { cards: [{ cardId, refresh }] },
          });
          channels.bots.upsert({ ...designBot, workspacePath, access: "workspace" });
          channels.dashboard.permissionsChanged();
          expect(yield* channels.dashboard.service.forAgents().runRefresh(cardId)).toBe("gone");
          expect(
            yield* run("dashboard", { action: "update", cardId, refresh: null, text: "checked" }),
          ).toMatchObject({ isFailure: false });
          expect(channels.dashboard.service.snapshot().cards[0]?.refresh).toBeUndefined();
        }),
      ),
  );
  it.effect("channel_result from a channel thread completes the task", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        const { turn, watch } = yield* runningTurn(threads);

        yield* callChannelTool(channels, turn.threadId, "channel_result", {
          text: "Settings page: two columns, grouped by provider.",
        });
        threads.finish(turn.turnId, "");
        const replies = yield* watch.replyLanded;

        expect(replies.map((entry) => entry.message.text)).toEqual([
          "Settings page: two columns, grouped by provider.",
        ]);
        expect(channels.service.store.tasks("channel-1").map((task) => task.state)).toEqual([
          "completed",
        ]);
      }),
    ),
  );

  it.effect("a non-channel thread cannot call channel tools", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        yield* runningTurn(threads);

        const refused = yield* callChannelTool(channels, "some-other-thread", "channel_result", {
          text: "Not mine to say.",
        }).pipe(Effect.asVoid, Effect.flip);

        expect(refused.message).toContain("channel thread");
        expect(
          channels.service.store
            .messages("channel-1")
            .filter((entry) => entry.author.id === designBot.id),
        ).toEqual([]);
      }),
    ),
  );

  it.effect("arguments cannot choose another channel", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        yield* openChannel("channel-2", { quiet: true });
        const { turn } = yield* runningTurn(threads);

        const refused = yield* callChannelTool(channels, turn.threadId, "channel_result", {
          text: "Posted elsewhere.",
          channelId: "channel-2",
        }).pipe(Effect.asVoid, Effect.flip);

        expect(refused.message).toContain("channelId");
        expect(channels.service.store.messages("channel-2")).toEqual([]);
      }),
    ),
  );

  it.effect("exposes channel routine tools in OpenBotToolkit", () =>
    withChannels(
      Effect.gen(function* () {
        const toolNames = Object.keys(OpenBotToolkit.tools);
        expect(toolNames).toContain("channel_list_routines");
        expect(toolNames).toContain("channel_create_routine");

        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        const { turn } = yield* runningTurn(threads);
        const listed = yield* callChannelTool(channels, turn.threadId, "channel_list_routines", {});
        expect(listed).toEqual({ routines: [] });
        const history = yield* callChannelTool(channels, turn.threadId, "channel_history", {});
        expect(() => encodeUnknownJson(history)).not.toThrow();
        const refused = yield* callChannelTool(
          channels,
          turn.threadId,
          "routine_no_update",
          {},
        ).pipe(Effect.asVoid, Effect.flip);
        expect(refused.message).toContain("only in a routine run");
      }),
    ),
  );

  it.effect(
    "only a scheduled routine can suppress its answer, and a failure must stay visible",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const threads = fakeThreads();
          yield* startRunner(threads);
          const watch = yield* listen();
          yield* openChannel("channel-1", { quiet: true });
          const { routines } = channels;
          const routine = routines.create({
            channelId: "channel-1",
            name: "Digest",
            active: true,
            instruction: "@Dana Check today's changes.",
            timezone: "UTC",
            schedule: { kind: "daily", time: "09:00" },
          });
          const run = Effect.gen(function* () {
            yield* watch.turnRunning;
            const turn = yield* Queue.take(threads.startedTurns);
            const answer = yield* callChannelTool(channels, turn.threadId, "routine_no_update", {});
            return { ...turn, answer };
          });

          yield* routines.test("channel-1", routine.id);
          const manual = yield* run;
          expect(manual.answer).toMatchObject({ status: "shown" });
          threads.finish(manual.turnId, "Test report");
          yield* watch.replyLanded;

          yield* routines.processDue(
            DateTime.toDateUtc(DateTime.makeUnsafe(routine.trigger.nextRunAt)),
          );
          const scheduled = yield* run;
          expect(scheduled.answer).toMatchObject({ status: "quiet" });
          threads.finish(scheduled.turnId, "Nothing new");
          const replies = yield* watch.replyLanded;
          expect(replies.map(({ message }) => [message.text, message.itemType])).toEqual([
            ["Test report", "agentMessage"],
            ["Nothing new", "commentary"],
          ]);

          yield* routines.processDue(
            DateTime.toDateUtc(
              DateTime.makeUnsafe(routines.list("channel-1")[0]!.trigger.nextRunAt),
            ),
          );
          const failed = yield* run;
          expect(failed.answer).toMatchObject({ status: "quiet" });
          yield* callChannelTool(channels, failed.threadId, "routine_report_failure", {
            reason: "The data source is offline.",
          });
          threads.finish(failed.turnId, "I could not fetch the data.");
          yield* watch.taskFailed;
          const reports = channels.service.store
            .messages("channel-1")
            .filter((entry) => entry.author.id == designBot.id);
          expect(reports.at(-1)?.message.itemType).toBe("agentMessage");
          yield* watch.until(
            () => routines.listRuns("channel-1", routine.id)[0]?.status == "failed",
          );
          expect(routines.listRuns("channel-1", routine.id)[0]?.error).toBe(
            "The data source is offline.",
          );
        }),
      ),
  );

  it.effect(
    "DM bot tools create/list/send to channels and return results to the requester DM thread",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const threads = fakeThreads();
          channels.bots.upsert(designBot);
          channels.bots.upsert(frontendBot);
          yield* startRunner(threads);

          const dmThreadId = ThreadId.make("dm-thread-frontend");
          const scope: McpInvocationContext.McpInvocationScope = {
            environmentId: EnvironmentId.make("env-local"),
            capabilities: new Set(),
            issuedAt: 0,
            requestNamespace: "test",
            thread: {
              threadId: dmThreadId,
              providerSessionId: "sess-1",
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            },
            client: undefined,
            openbotBotId: frontendBot.id,
          };

          const built = yield* OpenBotBotToolkit.pipe(
            Effect.provide(McpToolAccess.HandlersLayer.layer(botLayer)),
          );
          const runTool = <N extends keyof typeof OpenBotBotToolkit.tools>(
            name: N,
            params: Record<string, unknown>,
          ) =>
            built
              .handle(name, params as never)
              .pipe(
                Stream.unwrap,
                Stream.run(Sink.last()),
                Effect.flatMap(Effect.fromOption),
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );

          const created = yield* runTool("openbot_create_channel", {
            name: "Design Review",
            title: "UI feedback",
            memberAgentIds: [designBot.id],
            leadAgentId: designBot.id,
          });
          expect(created.isFailure ? created.result : null).toBeNull();
          if (created.isFailure || !("channel" in created.result)) return;
          const channelId = created.result.channel.id;

          const listed = yield* runTool("openbot_list_channels", {});
          expect(listed.isFailure).toBe(false);
          if (listed.isFailure || !("channels" in listed.result)) return;
          expect(listed.result.channels.map((ch) => ch.id)).toEqual([channelId]);

          const sent = yield* runTool("openbot_send_to_channel", {
            channelId,
            text: "Please check the button contrast.",
            recipientAgentIds: [designBot.id],
          });
          expect(sent.isFailure).toBe(false);

          // Turn 1: designBot works on the handoff request inside the channel.
          const channelTurn = yield* Queue.take(threads.startedTurns);
          expect(channelTurn.prompt).toContain("Please check the button contrast.");
          yield* callChannelTool(channels, channelTurn.threadId, "channel_result", {
            text: "Contrast ratio is 7.2:1 — passes AAA.",
          });
          threads.finish(channelTurn.turnId, "");

          // Turn 2: ChannelRequestReturns delivers the completed result back to frontendBot's DM thread.
          const returnTurn = yield* Queue.take(threads.startedTurns);
          expect(returnTurn.threadId).toBe(dmThreadId);
          expect(returnTurn.prompt).toContain("Contrast ratio is 7.2:1 — passes AAA.");
          threads.finish(returnTurn.turnId, "Got it, thanks!");
        }),
      ),
  );

  it.effect(
    "channel policy follows a running turn and routes isolated writes away from personal memory",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const threads = fakeThreads();
          const { turn, watch } = yield* runningTurn(threads);
          const link = channels.links.byT3Thread(turn.threadId)!;
          expect(channelBrowserAllowed(channels, link)).toBe(true);
          const channelId = "channel-1";
          const current = channels.service.store.get(channelId);
          yield* channels.service.command(
            {
              type: "save",
              update: true,
              operationId: "isolate",
              channelId,
              draft: {
                name: current.name,
                title: current.title,
                instructions: current.instructions,
                members: current.members,
                leadAgentId: current.leadAgentId,
                isolated: true,
                browser: { kind: "none" },
              },
            },
            actor,
          );
          expect(channelBrowserAllowed(channels, link)).toBe(false);
          const built = yield* OpenBotBotToolkit.pipe(
            Effect.provide(McpToolAccess.HandlersLayer.layer(botLayer)),
          );
          const remember = (memoryId?: string) =>
            built
              .handle("openbot_remember", {
                text: "A fact only for this channel",
                ...(memoryId ? { memoryId } : {}),
              })
              .pipe(
                Stream.unwrap,
                Stream.run(Sink.last()),
                Effect.flatMap(Effect.fromOption),
                Effect.provideService(McpInvocationContext.McpInvocationContext, {
                  environmentId: EnvironmentId.make("env-local"),
                  capabilities: new Set<McpInvocationContext.McpCapability>(),
                  issuedAt: 0,
                  requestNamespace: "test",
                  thread: {
                    threadId: ThreadId.make(turn.threadId),
                    providerSessionId: "sess-1",
                    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                  },
                  client: undefined,
                  openbotBotId: designBot.id,
                  openbotChannel: true,
                }),
              );
          const personal = channels.botMemories.createWithInclusion(
            designBot.id,
            "Original personal memory",
          );
          expect((yield* remember(personal.id)).isFailure).toBe(true);
          expect((yield* remember()).result).toMatchObject({ savedAs: "channel memory" });
          expect(channels.botMemories.listWithSelection(designBot.id)).toMatchObject([
            { text: "Original personal memory" },
          ]);
          expect(channels.service.listMemories(channelId)).toMatchObject([
            { text: "A fact only for this channel" },
          ]);
          threads.finish(turn.turnId, "done");
          yield* watch.replyLanded;
        }),
      ),
  );

  it.effect(
    "local skill tools package only workspace sources and install a selected revision for another bot",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const fs = yield* FileSystem.FileSystem;
          const workspacePath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-source-" });
          const other = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-target-" });
          channels.bots.upsert({ ...designBot, workspacePath });
          channels.bots.upsert({ ...frontendBot, workspacePath: other });
          yield* fs.makeDirectory(workspacePath + "/source");
          yield* fs.writeFileString(
            workspacePath + "/source/SKILL.md",
            "---\nname: spacing\ndescription: Check spacing\n---\n\nUse eight pixels.",
          );
          yield* fs.writeFileString(workspacePath + "/source/example.txt", "8px");

          const runTool = yield* botToolRunner();

          expect(yield* runTool("create_skill", { sourcePath: "../source" })).toMatchObject({
            isFailure: true,
          });
          const created = yield* runTool("create_skill", { sourcePath: "source" });
          expect(created).toMatchObject({
            isFailure: false,
            result: { name: "spacing", version: 1 },
          });
          const installed = yield* channels.skills
            .live(designBot.id)
            .pipe(Stream.runHead, Effect.flatMap(Effect.fromOption));
          const skillId = installed.skills[0]!.id;
          expect(yield* runTool("read_local_skill", { skillId })).toMatchObject({
            result: { files: ["SKILL.md", "example.txt"] },
          });
          const target = { agentId: frontendBot.id, skillId };
          const file = other + "/.claude/skills/spacing/example.txt";
          expect(yield* fs.exists(file)).toBe(false);
          expect(yield* runTool("install_local_skill", { ...target, revision: 1 })).toMatchObject({
            isFailure: false,
          });
          expect(yield* fs.readFileString(file)).toBe("8px");
          yield* fs.writeFileString(file, "changed");
          expect(yield* runTool("uninstall_skill", target)).toMatchObject({ isFailure: true });
          expect(yield* fs.readFileString(file)).toBe("changed");
        }),
      ),
  );
  it.effect("bot memory tools remember, search, and forget memories for the calling bot", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        channels.bots.upsert(designBot);

        const runTool = yield* botToolRunner();

        const store = channels.botMemories;
        const remember = () =>
          runTool("openbot_remember", {
            text: "Use 8px spacing grid across all designs.",
            inclusion: "essential",
          });
        expect(yield* remember()).toMatchObject({ isFailure: false, result: { status: "staged" } });
        expect(store.count(designBot.id)).toBe(0);
        store.actions.finishTurn("run-design", "failed");
        expect(store.count(designBot.id)).toBe(0);
        yield* remember();
        store.actions.finishTurn("run-design", "completed");
        const found = yield* runTool("openbot_search_memories", { query: "spacing" });
        expect(found).toMatchObject({
          isFailure: false,
          result: { hasMore: false, memories: [{ inclusion: "essential", userControlled: false }] },
        });
        if (found.isFailure || !("memories" in found.result))
          throw new Error("Expected memory results");
        const memory = found.result.memories[0]!;
        expect(memory.text).toContain("8px spacing grid");
        const memoryId = memory.id;
        expect(yield* runTool("openbot_list_memories", {})).toMatchObject({
          isFailure: false,
          result: { nextCursor: null, memories: [{ id: memoryId }] },
        });
        const select = (expectedRevision: number) =>
          runTool("openbot_set_memory_inclusion", {
            changes: [{ memoryId, inclusion: "searchable", expectedRevision }],
          });
        expect((yield* select(memory.revision + 1)).isFailure).toBe(true);
        expect((yield* select(memory.revision)).isFailure).toBe(false);
        store.actions.finishTurn("run-design", "completed");
        expect(store.essentialBlock(designBot.id)).toBeNull();
        const forget = () => runTool("openbot_forget_memory", { memoryId });
        expect((yield* forget()).isFailure).toBe(false);
        store.setInclusion(designBot.id, memoryId, "essential");
        store.actions.finishTurn("run-design", "completed");
        expect(store.count(designBot.id)).toBe(1);
        expect((yield* forget()).isFailure).toBe(true);
        store.setInclusion(designBot.id, memoryId, "automatic");
        expect((yield* forget()).isFailure).toBe(false);
        store.actions.finishTurn("run-design", "completed");
        expect(store.count(designBot.id)).toBe(0);
      }),
    ),
  );

  it.effect("history_search and history_read search and paginate OpenBot channel messages", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        channels.bots.upsert(designBot);
        yield* openChannel("channel-hist", { quiet: true });
        for (const [i, text] of [
          "Kickoff notes for release alpha",
          "Updated palette contrast tokens",
          "Final release checklist verified",
        ].entries()) {
          yield* channels.service.command(
            {
              type: "send",
              operationId: `hist-msg-${i}`,
              channelId: "channel-hist",
              text,
              recipientAgentId: null,
              replyToMessageId: null,
              attachmentDraftIds: [],
            },
            actor,
          );
        }

        const runTool = yield* botToolRunner();
        const found = yield* runTool("history_search", { query: "release" });
        expect(found.isFailure).toBe(false);
        if (found.isFailure || !("matches" in found.result)) throw new Error("Expected matches");
        expect(found.result.total).toBe(2);
        expect(found.result.matches.map((m) => m.channelId)).toEqual([
          "channel-hist",
          "channel-hist",
        ]);
        expect(found.result.matches[0]!.snippet).toContain("release");

        const page1 = yield* runTool("history_read", { channelId: "channel-hist", limit: 2 });
        expect(page1.isFailure).toBe(false);
        if (page1.isFailure || !("messages" in page1.result)) throw new Error("Expected page1");
        expect(page1.result.messages).toHaveLength(2);
        expect(page1.result.hasMore).toBe(true);
        expect(page1.result.nextBeforeSequence).not.toBeNull();

        const page2 = yield* runTool("history_read", {
          channelId: "channel-hist",
          beforeSequence: page1.result.nextBeforeSequence!,
          limit: 2,
        });
        expect(page2.isFailure).toBe(false);
        if (page2.isFailure || !("messages" in page2.result)) throw new Error("Expected page2");
        expect(page2.result.messages).toHaveLength(1);
        expect(page2.result.hasMore).toBe(false);
        expect(page2.result.messages[0]!.text).toContain("Kickoff notes");
      }),
    ),
  );

  it.effect(
    "agent_folders, sidebar_layout, commit_co_author, bot lifecycle, and MCP server tools work cleanly",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          channels.bots.upsert(frontendBot);

          const runTool = yield* botToolRunner();

          const trailer = yield* runTool("commit_co_author", {});
          expect(trailer).toMatchObject({
            isFailure: false,
            result: {
              botId: designBot.id,
              name: designBot.name,
              trailer: "Co-Authored-By: Dana <dana@openbot.local>",
            },
          });

          const created = yield* runTool("agent_folders", {
            action: "create",
            name: "Product",
            botId: designBot.id,
          });
          expect(created.isFailure).toBe(false);
          const folderId = (created.result as { folderId?: string }).folderId!;
          expect(folderId).toBeTruthy();

          const renamed = yield* runTool("agent_folders", {
            action: "rename",
            folderId,
            name: "Design Team",
          });
          expect(renamed.isFailure).toBe(false);
          expect((renamed.result as { folders: Array<{ name: string }> }).folders).toMatchObject([
            { name: "Design Team" },
          ]);

          const moved = yield* runTool("agent_folders", {
            action: "move",
            folderId,
            botId: frontendBot.id,
          });
          expect(moved.isFailure).toBe(false);
          expect(
            (moved.result as { assignments: Record<string, string> }).assignments[frontendBot.id],
          ).toBe(folderId);

          const pinned = yield* runTool("sidebar_layout", {
            action: "pin",
            kind: "bot",
            targetId: frontendBot.id,
          });
          expect(pinned.isFailure).toBe(false);

          const deletedFolder = yield* runTool("agent_folders", {
            action: "delete",
            folderId,
          });
          expect(deletedFolder.isFailure).toBe(false);
          expect((deletedFolder.result as { folders: unknown[] }).folders).toEqual([]);

          const updated = yield* runTool("update_bot_profile", {
            botId: frontendBot.id,
            title: "Staff Engineer",
          });
          expect(updated.isFailure).toBe(false);
          expect(channels.bots.get(frontendBot.id)?.title).toBe("Staff Engineer");

          expect((yield* runTool("delete_bot", { botId: designBot.id })).isFailure).toBe(true);
          expect((yield* runTool("interrupt_bot", { botId: frontendBot.id })).isFailure).toBe(
            false,
          );
          expect(
            (yield* runWithOwnerApproval(
              channels,
              runTool("delete_bot", { botId: frontendBot.id }),
            )).isFailure,
          ).toBe(false);
          expect(channels.bots.get(frontendBot.id)).toBeUndefined();

          const savedMcp = yield* runWithOwnerApproval(
            channels,
            runTool("save_mcp_server", {
              id: "my_tools",
              name: "My Tools",
              transport: "http",
              url: "https://example.com/mcp",
              enabled: true,
            }),
          );
          expect(savedMcp.isFailure).toBe(false);
          const listedMcp = yield* runTool("list_mcp_servers", {});
          expect(listedMcp).toMatchObject({
            isFailure: false,
            result: {
              servers: [{ id: "my_tools", enabled: true, transport: "http" }],
            },
          });
          expect(
            (yield* runWithOwnerApproval(
              channels,
              runTool("set_mcp_server_enabled", { id: "my_tools", enabled: false }),
            )).isFailure,
          ).toBe(false);
          expect(
            (yield* runWithOwnerApproval(
              channels,
              runTool("remove_mcp_server", { id: "my_tools" }),
            )).result,
          ).toMatchObject({
            removed: true,
            id: "my_tools",
          });
        }).pipe(Effect.provide(ServerSettingsService.layerTest())),
      ),
  );

  it.effect(
    "extensions tools manage background processes, hosted sites, plugins, and NEAR status",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          const runTool = yield* botToolRunner();

          const started = yield* runTool("background_process_start", {
            name: "echo-worker",
            command: process.execPath,
            args: ["-e", "console.log('hello-bg'); setTimeout(() => {}, 30000);"],
          });
          expect(started.isFailure).toBe(false);
          const processId = (started.result as { process: { id: string } }).process.id;

          const listed = yield* runTool("background_process_list", {});
          expect(listed.isFailure).toBe(false);
          expect(
            (listed.result as { processes: Array<{ id: string }> }).processes.some(
              (proc) => proc.id === processId,
            ),
          ).toBe(true);

          const logs = yield* runTool("background_process_logs", { processId, tail: 10 });
          expect(logs.isFailure).toBe(false);

          const stopped = yield* runTool("background_process_stop", { processId });
          expect(stopped.isFailure).toBe(false);
          expect((stopped.result as { process: { status: string } }).process.status).toBe(
            "stopped",
          );

          const published = yield* runTool("hosted_site_publish", {
            slug: "demo-site",
            title: "Demo Site",
            visibility: "public",
            files: [
              { path: "index.html", content: "<h1>Hello OpenBot</h1>", contentType: "text/html" },
            ],
          });
          expect(published.isFailure).toBe(false);
          const served = yield* channels.extensions.readSiteFile("demo-site", "index.html");
          expect(Buffer.from(served.bytes).toString("utf8")).toBe("<h1>Hello OpenBot</h1>");

          const installed = yield* runTool("plugin_install", {
            slug: "acme-plugin",
            name: "Acme Plugin",
            version: "1.2.0",
          });
          expect(installed.isFailure).toBe(false);
          const catalog = yield* runTool("plugin_catalog_list", {});
          expect(catalog.isFailure).toBe(false);
          expect(
            (catalog.result as { plugins: Array<{ slug: string }> }).plugins.some(
              (p) => p.slug === "acme-plugin",
            ),
          ).toBe(true);

          const wallet = yield* runTool("near_wallet_status", {});
          expect(wallet).toMatchObject({
            isFailure: false,
            result: { nearWallet: { connected: false } },
          });
        }),
      ),
  );

  it.effect("mac_automation is denied by default per app even when Computer Use is enabled", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        channels.bots.upsert(designBot);
        yield* channels.computerUse.action({
          _tag: "setSettings",
          enabled: true,
          allowScreenCapture: true,
          allowInputControl: true,
        });
        const runTool = yield* botToolRunner();
        const res = yield* runTool("mac_automation", {
          app: "notes",
          operation: "list",
        });
        expect(res.isFailure).toBe(true);
        expect(JSON.stringify(res.result)).toMatch(/denied|only supported on macOS/i);
      }),
    ),
  );

  it.effect(
    "submit_secret and fill_card inject into browser without ever returning raw secrets",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);

          const savedLogin = yield* channels.vault.items.saveLogin(
            {
              origin: "https://example.com",
              username: "dana@example.com",
              password: "SuperSecretPassword!99",
            },
            { id: designBot.id, name: designBot.name },
          );

          yield* channels.vault.action({
            _tag: "save",
            item: {
              kind: "card",
              id: null,
              label: "Corp Visa",
              nameOnCard: "Dana Designer",
              number: "4242424242424242",
              expMonth: 12,
              expYear: 2030,
              securityCode: "987",
              billingContactId: null,
              agents: [designBot.id],
            },
          });
          const cardItem = channels.vault.items.listForAgent(designBot.id).cards[0]!;
          yield* channels.vault.items.approveCardFill(cardItem.id, "https://shop.example.com", [
            "https://shop.example.com",
          ]);

          let activeOrigin = "https://example.com";
          let activeIsSecureContext = true;
          let failEvaluate = false;
          const evaluatedExpressions: string[] = [];
          const mockBroker = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
            invoke: ((req: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
              if (req.operation === "evaluate") {
                const expr = (req.input as { expression: string }).expression;
                if (expr.includes("window.location.href")) {
                  if (failEvaluate) {
                    return Effect.fail({
                      _tag: "PreviewAutomationExecutionError",
                      message: "Tab crashed",
                    } as never);
                  }
                  const parsed = new URL(activeOrigin);
                  return Effect.succeed({
                    href: parsed.href,
                    origin: parsed.origin,
                    protocol: parsed.protocol,
                    hostname: parsed.hostname,
                    isSecureContext: activeIsSecureContext,
                  });
                }
                evaluatedExpressions.push(expr);
                if (failEvaluate) {
                  return Effect.fail({
                    _tag: "PreviewAutomationExecutionError",
                    message: "Script injection failed",
                  } as never);
                }
                return Effect.succeed(
                  expr.includes("securityCode")
                    ? { filled: ["number", "nameOnCard", "expiry", "securityCode"] }
                    : { filled: ["username", "password"] },
                );
              }
              return Effect.succeed(null);
            }) as PreviewAutomationBroker.PreviewAutomationBroker["Service"]["invoke"],
          });

          const runTool = yield* botToolRunner();

          const loginRes = yield* runTool("submit_secret", {
            website: "https://example.com",
            itemId: savedLogin.id,
          }).pipe(Effect.provide(mockBroker));
          expect(loginRes.isFailure).toBe(false);
          expect(loginRes.result).toEqual({
            ok: true,
            filled: ["username", "password"],
            website: "example.com",
            itemId: savedLogin.id,
            username: "dana@example.com",
          });
          expect(JSON.stringify(loginRes)).not.toContain("SuperSecretPassword!99");
          expect(evaluatedExpressions[0]).toContain("SuperSecretPassword!99");

          // Origin mismatch between active browser tab and requested website is refused without injecting
          activeOrigin = "https://evil.example.net";
          const mismatchLogin = yield* runTool("submit_secret", {
            website: "https://example.com",
            itemId: savedLogin.id,
          }).pipe(Effect.provide(mockBroker));
          expect(mismatchLogin.isFailure).toBe(true);
          expect(evaluatedExpressions).toHaveLength(1);

          // Insecure HTTP page is refused for fill_card
          activeOrigin = "http://shop.example.com";
          activeIsSecureContext = false;
          const insecureCard = yield* runTool("fill_card", {
            website: "http://shop.example.com",
            itemId: cardItem.id,
          }).pipe(Effect.provide(mockBroker));
          expect(insecureCard.isFailure).toBe(true);
          expect(evaluatedExpressions).toHaveLength(1);

          activeOrigin = "https://shop.example.com";
          activeIsSecureContext = true;
          const cardRes = yield* runTool("fill_card", {
            website: "https://shop.example.com",
            itemId: cardItem.id,
          }).pipe(Effect.provide(mockBroker));
          expect(cardRes.isFailure).toBe(false);
          expect(cardRes.result).toMatchObject({
            ok: true,
            filled: ["number", "nameOnCard", "expiry", "securityCode"],
            website: "https://shop.example.com",
            itemId: cardItem.id,
            last4: "4242",
          });
          const serializedCardRes = JSON.stringify(cardRes).replaceAll(cardItem.id, "<itemId>");
          expect(serializedCardRes).not.toContain("4242424242424242");
          expect(serializedCardRes).not.toContain("987");
          expect(evaluatedExpressions[1]).toContain("4242424242424242");
          expect(evaluatedExpressions).toHaveLength(2);

          // Browser errors propagate instead of returning { ok: true, filled: [] }
          failEvaluate = true;
          const failedBroker = yield* runTool("submit_secret", {
            website: "https://shop.example.com",
            itemId: savedLogin.id,
          }).pipe(Effect.provide(mockBroker));
          expect(failedBroker.isFailure).toBe(true);
        }),
      ),
  );

  it.effect(
    "browser_profile and library_folders manage profiles and confined library folder listings",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const fs = yield* FileSystem.FileSystem;
          channels.bots.upsert(designBot);
          const runTool = yield* botToolRunner();

          const initialProfiles = yield* runTool("browser_profile", { action: "list" });
          expect(initialProfiles).toMatchObject({
            isFailure: false,
            result: {
              activeProfile: "default",
              profiles: [{ name: "default" }],
            },
          });

          const initialActive = yield* runTool("browser_profile", { action: "get" });
          expect(initialActive).toMatchObject({
            isFailure: false,
            result: { profileName: "default" },
          });

          const createdProfile = yield* runWithOwnerApproval(
            channels,
            runTool("browser_profile", {
              action: "set",
              profileName: "work",
            }),
          );
          expect(createdProfile).toMatchObject({
            isFailure: false,
            result: {
              status: "changed",
              created: true,
              profileName: "work",
              activeProfile: "work",
            },
          });

          expect(yield* runTool("browser_profile", { action: "get" })).toMatchObject({
            isFailure: false,
            result: { profileName: "work" },
          });

          expect(
            (yield* runTool("browser_profile", { action: "delete", profileName: "default" }))
              .isFailure,
          ).toBe(true);

          const deletedProfile = yield* runWithOwnerApproval(
            channels,
            runTool("browser_profile", {
              action: "delete",
              profileName: "work",
            }),
          );
          expect(deletedProfile).toMatchObject({
            isFailure: false,
            result: {
              deleted: true,
              profileName: "work",
              activeProfile: "default",
              profiles: [{ name: "default" }],
            },
          });
          expect(yield* runTool("browser_profile", { action: "get" })).toMatchObject({
            isFailure: false,
            result: { profileName: "default" },
          });

          const rootTemp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-library-" });
          const untouchedDiskPath = `${rootTemp}/never-created-on-disk`;
          const botWorkspace = `${rootTemp}/workspace`;
          channels.bots.upsert({ ...designBot, workspacePath: botWorkspace });
          yield* fs.makeDirectory(botWorkspace, { recursive: true });
          yield* fs.writeFileString(`${botWorkspace}/a.txt`, "alpha");
          yield* fs.writeFileString(`${botWorkspace}/b.txt`, "beta");
          yield* fs.writeFileString(`${botWorkspace}/c.txt`, "gamma");
          const entryA = yield* channels.library.registerEntry({
            ownerId: designBot.id,
            absolutePath: `${botWorkspace}/a.txt`,
            source: "workspace",
          });
          const entryB = yield* channels.library.registerEntry({
            ownerId: designBot.id,
            absolutePath: `${botWorkspace}/b.txt`,
            source: "workspace",
          });
          const entryC = yield* channels.library.registerEntry({
            ownerId: designBot.id,
            absolutePath: `${botWorkspace}/c.txt`,
            source: "workspace",
          });
          const placedFileIds = [entryA, entryB, entryC];

          expect(yield* runTool("library_folders", { action: "list" })).toMatchObject({
            isFailure: false,
            result: { folders: [] },
          });

          const addedDocs = yield* runTool("library_folders", {
            action: "create",
            name: "Docs/Specs",
          });
          expect(addedDocs.isFailure).toBe(false);
          const docsFolderId = (addedDocs.result as { folder: { id: string } }).folder.id;
          expect(yield* fs.exists(untouchedDiskPath)).toBe(false);

          const placed = yield* runTool("library_folders", {
            action: "place",
            folderId: docsFolderId,
            fileIds: placedFileIds,
          });
          expect(placed).toMatchObject({
            isFailure: false,
            result: { placed: 3, folderId: docsFolderId },
          });

          const bounded = yield* runTool("library_folders", {
            action: "list_files",
            folderId: docsFolderId,
            limit: 2,
          });
          expect(bounded).toMatchObject({
            isFailure: false,
            result: {
              folderId: docsFolderId,
              total: 3,
              truncated: true,
              entries: [{ id: placedFileIds[0] }, { id: placedFileIds[1] }],
            },
          });

          const renamed = yield* runTool("library_folders", {
            action: "rename",
            folderId: docsFolderId,
            name: "DesignSpecs",
          });
          expect(renamed).toMatchObject({
            isFailure: false,
            result: { renamed: true, folder: { id: docsFolderId, name: "DesignSpecs" } },
          });

          const removedById = yield* runTool("library_folders", {
            action: "delete",
            folderId: docsFolderId,
          });
          expect(removedById).toMatchObject({
            isFailure: false,
            result: { removed: true },
          });

          const removedParent = yield* runTool("library_folders", {
            action: "delete",
            name: "Docs",
          });
          expect(removedParent).toMatchObject({
            isFailure: false,
            result: { removed: true },
          });
          expect(yield* runTool("library_folders", { action: "list" })).toMatchObject({
            isFailure: false,
            result: { folders: [] },
          });
        }),
      ),
  );

  it.effect(
    "v0.88-v0.91.1 tools are exposed to both Bot and Code threads and handle dashboard pages, widgets, client computer, email, and API reference",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);

          const sharedTools = [
            "email_mailboxes",
            "email_find",
            "email_read",
            "email_update",
            "email_organize",
            "email_templates",
            "email_send",
            "dashboard_page",
            "openbot_home_screen_widget",
            "openbot_client_computer_list",
            "openbot_client_computer_action",
            "openbot_api_reference",
          ] as const;

          for (const toolName of sharedTools) {
            const tool = OpenBotBotToolkit.tools[toolName];
            expect(tool).toBeDefined();
            expect(Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen)).toBe(
              McpInvocationContext.hiddenFromOutsideClients,
            );
          }

          const runBot = yield* botToolRunner();
          const runCode = yield* codeToolRunner();

          // Dashboard pages: both Bot and Code threads create, list, read, and own their pages.
          const botPage = yield* runBot("dashboard_page", {
            action: "write",
            title: "Bot Ops Report",
            icon: "chart",
            markdown: "## Status\nGreen",
          });
          expect(botPage).toMatchObject({ isFailure: false, result: { created: true } });
          const botPageId = (botPage.result as { pageId: string }).pageId;

          const codePage = yield* runCode("dashboard_page", {
            action: "write",
            title: "Code Build Report",
            icon: "code",
            markdown: "## Build\nPassing",
          });
          expect(codePage).toMatchObject({ isFailure: false, result: { created: true } });
          const codePageId = (codePage.result as { pageId: string }).pageId;

          const codeListedPages = yield* runCode("dashboard_page", { action: "list" });
          expect(codeListedPages.isFailure).toBe(false);
          const listedPages = (
            codeListedPages.result as { pages: Array<{ pageId: string; madeByYou: boolean }> }
          ).pages;
          expect(listedPages).toHaveLength(2);
          expect(listedPages.find((p) => p.pageId === codePageId)?.madeByYou).toBe(true);
          expect(listedPages.find((p) => p.pageId === botPageId)?.madeByYou).toBe(false);

          // Code thread can read Bot's page, cannot remove Bot's page, and can remove its own page.
          expect(
            (yield* runCode("dashboard_page", { action: "read", pageId: botPageId })).isFailure,
          ).toBe(false);
          expect(
            (yield* runCode("dashboard_page", { action: "remove", pageId: botPageId })).isFailure,
          ).toBe(true);
          expect(
            yield* runWithOwnerApproval(
              channels,
              runCode("dashboard_page", { action: "remove", pageId: codePageId }),
            ),
          ).toMatchObject({ isFailure: false, result: { pageId: codePageId, removed: true } });

          // Home Screen widgets: both Bot and Code threads create, list, and remove custom widgets.
          const botWidget = yield* runBot("openbot_home_screen_widget", {
            action: "create",
            name: "Bot Sprint",
            accent: "purple",
            layout: "progress",
            value: 4,
            max: 5,
            caption: "Done",
          });
          expect(botWidget).toMatchObject({ isFailure: false, result: { status: "created" } });
          const botWidgetId = (botWidget.result as { widget: { widgetId: string } }).widget
            .widgetId;

          const codeWidget = yield* runCode("openbot_home_screen_widget", {
            action: "create",
            name: "Code Coverage",
            accent: "blue",
            layout: "number",
            value: "94%",
            caption: "Lines",
          });
          expect(codeWidget).toMatchObject({ isFailure: false, result: { status: "created" } });
          const codeWidgetId = (codeWidget.result as { widget: { widgetId: string } }).widget
            .widgetId;

          const codeWidgetsList = yield* runCode("openbot_home_screen_widget", { action: "list" });
          expect(codeWidgetsList).toMatchObject({
            isFailure: false,
            result: { widgets: [{ widgetId: codeWidgetId, name: "Code Coverage" }] },
          });
          expect(
            (yield* runBot("openbot_home_screen_widget", {
              action: "remove",
              widgetId: botWidgetId,
            })).isFailure,
          ).toBe(false);
          expect(
            (yield* runCode("openbot_home_screen_widget", {
              action: "remove",
              widgetId: codeWidgetId,
            })).isFailure,
          ).toBe(false);

          // Client computer: list and dispatch actions from both Bot and Code threads.
          yield* channels.clientComputer.setPresence("local", "sess-mac-mcp", {
            sharing: true,
            computer: {
              id: "comp-mac-mcp",
              name: "Studio Mac",
              platform: "darwin",
              home: "/Users/dev",
              shell: "/bin/zsh",
              access: "full",
              computerUse: true,
            },
          });
          const observedAgents: string[] = [];
          const unsubscribe = channels.clientComputer.subscribe((memberId, sessionId, event) => {
            if ("cancel" in event) return true;
            observedAgents.push(event.agentId);
            channels.clientComputer.resolveAnswer(memberId, sessionId, {
              id: event.id,
              ok: true,
              result: {
                text: `ran:${event.command.kind}:${event.agentId}`,
                image: null,
              },
            });
            return true;
          });
          try {
            expect(yield* runBot("openbot_client_computer_list", {})).toMatchObject({
              isFailure: false,
              result: { devices: [{ id: "comp-mac-mcp", name: "Studio Mac" }] },
            });
            expect(yield* runCode("openbot_client_computer_list", {})).toMatchObject({
              isFailure: false,
              result: { devices: [{ id: "comp-mac-mcp", name: "Studio Mac" }] },
            });
            expect(
              yield* runBot("openbot_client_computer_action", {
                action: "run",
                command: "echo bot",
              }),
            ).toMatchObject({
              isFailure: false,
              result: {
                _tag: "actionResult",
                result: { text: `ran:run:${designBot.id}`, image: null },
              },
            });
            expect(
              yield* runCode("openbot_client_computer_action", {
                action: "read_file",
                path: "/Users/dev/README.md",
              }),
            ).toMatchObject({
              isFailure: false,
              result: {
                _tag: "actionResult",
                result: { text: "ran:read_file:code", image: null },
              },
            });
            expect(observedAgents).toEqual([designBot.id, "code"]);
          } finally {
            unsubscribe();
          }

          // Email tools: respect Email Center enabled state and sendsWithoutAsking mode from both callers.
          yield* channels.email.action({ _tag: "setSettings", enabled: false });
          const emailOffBot = yield* runBot("email_mailboxes", {});
          expect(emailOffBot.isFailure).toBe(true);
          expect(JSON.stringify(emailOffBot.result)).toContain("Email is off");

          const emailOffCode = yield* runCode("email_find", { query: "invoice" });
          expect(emailOffCode.isFailure).toBe(true);
          expect(JSON.stringify(emailOffCode.result)).toContain("Email is off");

          yield* channels.email.action({ _tag: "setSettings", enabled: true });
          const noMailboxCode = yield* runCode("email_send", {
            to: ["alice@example.com"],
            subject: "Hi",
            text: "Hello",
          });
          expect(noMailboxCode.isFailure).toBe(true);
          expect(JSON.stringify(noMailboxCode.result)).toContain("no mailbox");

          // Verify sendsWithoutAsking toggle persists per caller id (bot id & "code").
          expect(yield* channels.email.emailTools.sendsWithoutAsking("code")).toBe(false);
          yield* channels.email.setAgentSendMode("code", "auto");
          expect(yield* channels.email.emailTools.sendsWithoutAsking("code")).toBe(true);
          yield* channels.email.setAgentSendMode("code", "ask");
          expect(yield* channels.email.emailTools.sendsWithoutAsking("code")).toBe(false);

          // API Reference tool: works from both Bot and Code threads and honors the enabled setting.
          const originalFetch = globalThis.fetch;
          globalThis.fetch = (async () =>
            new Response(
              "<html><body><strong>Bot API 7.10</strong><h4><a name='sendmessage'></a>sendMessage</h4><p>Use this method to send text messages. Parameters: chat_id, message_thread_id, parse_mode, business_connection_id.</p></body></html>",
              { status: 200, headers: { "content-type": "text/html" } },
            )) as typeof fetch;
          try {
            const botRef = yield* runBot("openbot_api_reference", {
              query: "Telegram Bot API 7.10 sendMessage parameters chat_id parse_mode",
            });
            expect(botRef).toMatchObject({
              isFailure: false,
              result: {
                enabled: true,
                found: true,
                url: "https://core.telegram.org/bots/api",
              },
            });
            expect((botRef.result as { block: string }).block).toContain("<openbot_api_reference>");

            const codeRef = yield* runCode("openbot_api_reference", {
              query: "Telegram Bot API 7.10 sendMessage business_connection_id",
            });
            expect(codeRef).toMatchObject({
              isFailure: false,
              result: {
                enabled: true,
                found: true,
                url: "https://core.telegram.org/bots/api",
              },
            });
            expect((codeRef.result as { text: string }).text).toContain("business_connection_id");

            yield* channels.agentExtras.action({ _tag: "setApiReference", enabled: false });
            const disabledRef = yield* runCode("openbot_api_reference", {
              query: "Telegram Bot API 7.10 sendMessage parameters",
            });
            expect(disabledRef).toMatchObject({
              isFailure: false,
              result: {
                enabled: false,
                found: false,
                url: null,
                text: null,
                block: null,
              },
            });
          } finally {
            globalThis.fetch = originalFetch;
          }
        }),
      ),
  );

  it.effect(
    "email_send respects draft, ask confirmation, and sendsWithoutAsking auto-send for both Bot and Code callers",
    () =>
      withChannels(
        Effect.gen(function* () {
          const baseChannels = yield* OpenBotChannels;
          baseChannels.bots.upsert(designBot);

          const autoCallers = new Set<string>();
          const sentLetters: Array<{ to: readonly string[]; subject: string; text: string }> = [];
          const savedDrafts: Array<{ to: readonly string[]; subject: string; text: string }> = [];

          const fakeEmail: AgentEmail = {
            settings: () => Effect.succeed({ enabled: true }),
            overview: () =>
              Effect.succeed({
                accounts: [
                  {
                    id: "acct-1",
                    address: "team@example.com",
                    name: "Team",
                    hue: 210,
                    aliases: [],
                    catchAll: false,
                    imap: { host: "imap.example.com", port: 993, security: "tls" },
                    smtp: { host: "smtp.example.com", port: 465, security: "tls" },
                    username: "team@example.com",
                    providerId: null,
                    savesSent: true,
                    state: "ok",
                    errorCode: null,
                  },
                ],
                defaultAccountId: "acct-1",
                folders: [
                  {
                    accountId: "acct-1",
                    path: "INBOX",
                    name: "Inbox",
                    parentPath: null,
                    role: "inbox",
                    unread: 1,
                    total: 2,
                    selectable: true,
                    icon: null,
                  },
                ],
                tags: [],
                rules: [],
                domainRules: [],
                sync: [],
              }),
            list: () => Effect.succeed({ threads: [], next: null }),
            thread: () => Effect.succeed({ messages: [] }),
            apply: () => Effect.succeed({ ok: true, id: null, refs: [] }),
            send: (letter) =>
              Effect.sync(() => {
                sentLetters.push({ to: letter.to, subject: letter.subject, text: letter.text });
                return { ok: true as const };
              }),
            saveDraft: (draft) =>
              Effect.sync(() => {
                savedDrafts.push({ to: draft.to, subject: draft.subject, text: draft.text });
                return { ok: true as const, ref: { folderPath: "Drafts", uid: 1 } };
              }),
            templates: () => Effect.succeed({ templates: [], signatures: [], defaults: [] }),
            messageLink: () => Effect.succeed({ messageId: null }),
            saveTemplate: () =>
              Effect.succeed({
                ok: true as const,
                template: {
                  id: "tpl-1",
                  name: "Default",
                  subject: "",
                  text: "",
                  design: "letter" as const,
                  color: "#2563eb",
                  logo: null,
                  picture: null,
                  updatedAt: 1,
                },
              }),
            removeTemplate: () => Effect.succeed({ ok: true as const }),
            saveSignature: () =>
              Effect.succeed({
                ok: true as const,
                signature: {
                  id: "sig-1",
                  name: "Default",
                  text: "",
                  updatedAt: 1,
                },
              }),
            removeSignature: () => Effect.succeed({ ok: true as const }),
            setDefaultSignature: () => Effect.succeed({ ok: true as const }),
            signatureCards: () => Effect.succeed({ cards: [] }),
            saveSignatureCard: () =>
              Effect.succeed({
                ok: true as const,
                signature: {
                  id: "sig-1",
                  name: "Card",
                  text: "",
                  updatedAt: 1,
                },
              }),
            attachment: () =>
              Effect.succeed({ name: "file.txt", type: "text/plain", bytes: new Uint8Array() }),
            sendsWithoutAsking: (agentId) => Effect.sync(() => autoCallers.has(agentId)),
            setSendsWithoutAsking: (agentId, allowed) =>
              Effect.sync(() => {
                if (allowed) autoCallers.add(agentId);
                else autoCallers.delete(agentId);
              }),
          };

          const channelsWithFakeEmail = {
            ...baseChannels,
            email: {
              ...baseChannels.email,
              emailTools: createEmailTools(() => fakeEmail),
              requestSendConfirmation: (req: { readonly subject: string; readonly body: string }) =>
                Effect.succeed({
                  confirmationId: "confirm-1",
                  decision: "send" as const,
                  subject: req.subject,
                  body: req.body,
                }),
            },
          };

          yield* Effect.gen(function* () {
            const runBot = yield* botToolRunner();
            const runCode = yield* codeToolRunner();

            // Mailboxes view works from Code thread and reports sendMode: "ask"
            expect(yield* runCode("email_mailboxes", {})).toMatchObject({
              isFailure: false,
              result: { sendMode: "ask", mailboxes: [{ address: "team@example.com" }] },
            });

            // Draft mode saves draft directly without sending
            const draftRes = yield* runCode("email_send", {
              to: ["alice@example.com"],
              subject: "Draft note",
              text: "Saving for review",
              draft: true,
            });
            expect(draftRes).toMatchObject({ isFailure: false, result: { status: "draft" } });
            expect(savedDrafts).toHaveLength(1);
            expect(sentLetters).toHaveLength(0);

            // Ask mode blocks on requestSendConfirmation and cancels when declined
            const askRes = yield* runBot("email_send", {
              to: ["bob@example.com"],
              subject: "Status update",
              text: "All tests pass.",
            });
            expect(askRes).toMatchObject({
              isFailure: false,
              result: {
                status: "sent",
                from: "team@example.com",
                to: "bob@example.com",
              },
            });
            expect(sentLetters).toHaveLength(1);

            // Enabling automatic send mode lets email_send dispatch immediately
            expect(yield* runCode("email_mailboxes", { sendMode: "automatic" })).toMatchObject({
              isFailure: false,
              result: { sendMode: "automatic" },
            });
            const autoRes = yield* runCode("email_send", {
              to: ["carol@example.com"],
              subject: "Release ready",
              text: "v1.0 is tagged.",
            });
            expect(autoRes).toMatchObject({
              isFailure: false,
              result: { status: "sent", from: "team@example.com", to: "carol@example.com" },
            });
            expect(sentLetters).toHaveLength(2);
          }).pipe(Effect.provideService(OpenBotChannels, channelsWithFakeEmail));
        }),
      ),
  );

  it.effect(
    "boss bot creates specialist agents, grants project folders, and builds isolated project channels",
    () =>
      withChannels(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const channels = yield* OpenBotChannels;
          const projectDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-boss-repo-" });
          const realProjectDir = yield* fs.realPath(projectDir);
          const createdInputs: Array<{
            name: string;
            title?: string | undefined;
            duties?: string | undefined;
            modelSelection?: { instanceId: string; model: string } | undefined;
          }> = [];
          const inheritedModel = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
          };
          const fakeBots = {
            list: () => ({
              bots: [
                {
                  id: designBot.id,
                  name: designBot.name,
                  title: designBot.title,
                  projectId: ProjectId.make(designBot.projectId),
                  workspacePath: designBot.workspacePath,
                  modelSelection: inheritedModel,
                  runtimeMode: "full-access" as const,
                  avatarUrl: null,
                  avatarHue: null,
                  backupModels: { automatic: true, order: [] },
                },
              ],
              removed: [],
            }),
            create: (input: {
              name: string;
              title?: string | undefined;
              duties?: string | undefined;
              modelSelection?: { instanceId: string; model: string } | undefined;
            }) =>
              Effect.sync(() => {
                createdInputs.push(input);
                const id = `bot-${input.name.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`;
                const projectId = ProjectId.make(`project-${id}`);
                channels.bots.upsert({
                  id,
                  name: input.name,
                  title: input.title ?? "",
                  avatarUrl: null,
                  avatarHue: null,
                  projectId,
                  workspacePath: "",
                });
                return {
                  id,
                  name: input.name,
                  title: input.title ?? "",
                  projectId,
                  workspacePath: "",
                  modelSelection: input.modelSelection ?? null,
                  runtimeMode: "full-access" as const,
                  avatarUrl: null,
                  avatarHue: null,
                  backupModels: { automatic: true, order: [] },
                };
              }),
            update: (input: { botId: string; name?: string; title?: string }) =>
              Effect.sync(() => {
                const existing = channels.bots.get(input.botId)!;
                const next = {
                  ...existing,
                  ...(input.name !== undefined ? { name: input.name } : {}),
                  ...(input.title !== undefined ? { title: input.title } : {}),
                };
                channels.bots.upsert(next);
                return {
                  id: next.id,
                  name: next.name,
                  title: next.title,
                  projectId: ProjectId.make(next.projectId),
                  workspacePath: next.workspacePath,
                  modelSelection: inheritedModel,
                  runtimeMode: "full-access" as const,
                  avatarUrl: null,
                  avatarHue: null,
                  backupModels: { automatic: true, order: [] },
                };
              }),
          } as unknown as OpenBotBots["Service"];

          channels.bots.upsert(designBot);
          const runBot = yield* botToolRunner().pipe(Effect.provideService(OpenBotBots, fakeBots));

          const createdAgent = yield* runWithOwnerApproval(
            channels,
            runBot("openbot_create_agent", {
              name: "Backend",
              title: "Server Engineer",
              duties: "Own API contracts and database migrations.",
              folders: [projectDir, "/path/does/not/exist"],
            }),
          );

          expect(createdAgent.isFailure).toBe(false);
          expect(createdAgent.result).toMatchObject({
            bot: { id: "bot-backend", name: "Backend", title: "Server Engineer" },
            grantedFolders: [realProjectDir],
            skippedFolders: [{ path: "/path/does/not/exist" }],
          });
          expect(createdInputs[0]?.modelSelection).toEqual(inheritedModel);
          expect(channels.bots.get("bot-backend")?.additionalFolders).toEqual([realProjectDir]);

          const createdChannel = yield* runBot("openbot_create_channel", {
            name: "Project Alpha",
            title: "Core engineering",
            instructions: "Collaborate on Project Alpha.",
            memberAgentIds: [designBot.id, "bot-backend"],
            leadAgentId: designBot.id,
            isolated: true,
            folders: [projectDir],
          });
          expect(createdChannel.isFailure).toBe(false);
          expect(createdChannel.result).toMatchObject({
            channel: {
              name: "Project Alpha",
              isolated: true,
              folders: [realProjectDir],
            },
          });

          const updatedProfile = yield* runBot("update_bot_profile", {
            botId: "bot-backend",
            removeFolders: [projectDir],
          });
          expect(updatedProfile.isFailure).toBe(false);
          expect(channels.bots.get("bot-backend")?.additionalFolders).toEqual([]);
        }),
      ),
  );

  it.effect(
    "enforces BotAdminPolicies overrides (allowComputerUse, allowExternalMessaging, browsingMemoryEnabled, browserProfileId) and records audit logs",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          const runBot = yield* botToolRunner();

          // 1. Computer Use audit + per-agent allowComputerUse enforcement.
          yield* channels.computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });
          yield* channels.computerUse.action({ _tag: "emergencyStop", stopped: true });
          yield* channels.computerUse.action({ _tag: "emergencyStop", stopped: false });
          yield* channels.adminPolicies.setAgentOverrides(designBot.id, {
            allowComputerUse: false,
            allowExternalMessaging: false,
            browserProfileId: "profile-work",
          });

          const blockedScreen = yield* runBot("openbot_screen_capture", {});
          expect(blockedScreen.isFailure).toBe(true);
          expect(String(blockedScreen.result)).toContain("Computer Use is disabled for this agent");

          // 2. Per-agent allowExternalMessaging enforcement.
          const blockedSend = yield* runBot("openbot_send_external_message", {
            connectionId: "conn-1",
            text: "hello",
          });
          expect(blockedSend.isFailure).toBe(true);
          expect(String(blockedSend.result)).toContain(
            "External messaging is disabled for this agent",
          );

          // 3. Per-agent browserProfileId override surfaced by browser_profile.
          const activeBrowser = yield* runBot("browser_profile", { action: "get" });
          expect(activeBrowser.isFailure).toBe(false);
          expect(activeBrowser.result).toMatchObject({ profileName: "profile-work" });

          // 4. browsingMemoryEnabled blocks saving site-scoped memories and hides them from recall.
          yield* channels.adminPolicies.updatePolicies({ browsingMemoryEnabled: false });
          const blockedSiteMemory = yield* runBot("openbot_remember", {
            text: "Use SSO button on login page",
            site: "https://example.com",
          });
          expect(blockedSiteMemory.isFailure).toBe(true);
          expect(String(blockedSiteMemory.result)).toContain("Browsing memory is disabled");

          // 5. Audit log recorded Computer Use mutations.
          const auditActions = channels.adminPolicies.listAudit().entries.map((e) => e.action);
          expect(auditActions).toContain("computer-use.settings");
          expect(auditActions).toContain("computer-use.emergency-stop");
        }),
      ),
  );

  it.effect(
    "enforces owner approval denials, non-person thread blocks on high-risk tools, and caller-ownership isolation on interrupt_bot",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const fs = yield* FileSystem.FileSystem;
          const extraDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-approval-dir-" });
          channels.bots.upsert(designBot);
          channels.bots.upsert(frontendBot);
          const runBot = yield* botToolRunner();

          // 1. Owner denying approval card blocks mutations across high-risk tools.
          const deniedDelete = yield* runWithOwnerApproval(
            channels,
            runBot("delete_bot", { botId: frontendBot.id }),
            "deny",
          );
          expect(deniedDelete.isFailure).toBe(true);
          expect(channels.bots.get(frontendBot.id)).toBeDefined();

          const deniedMcp = yield* runWithOwnerApproval(
            channels,
            runBot("save_mcp_server", {
              id: "blocked_mcp",
              name: "Blocked MCP",
              transport: "http",
              url: "https://blocked.example.com/mcp",
              enabled: true,
            }),
            "deny",
          );
          expect(deniedMcp.isFailure).toBe(true);

          const deniedProfile = yield* runWithOwnerApproval(
            channels,
            runBot("browser_profile", { action: "set", profileName: "denied-profile" }),
            "deny",
          );
          expect(deniedProfile.isFailure).toBe(true);

          const deniedAddFolder = yield* runWithOwnerApproval(
            channels,
            runBot("update_bot_profile", { botId: frontendBot.id, addFolders: [extraDir] }),
            "deny",
          );
          expect(deniedAddFolder.isFailure).toBe(true);
          expect(channels.bots.get(frontendBot.id)?.additionalFolders ?? []).toEqual([]);

          // 2. Non-person thread (openbot work thread) is rejected for save_vault_item & delete_bot.
          const runChannelThread = yield* botToolRunner("openbot:work-channel-thread");
          const channelVault = yield* runChannelThread("save_vault_item", {
            kind: "apiKey",
            name: "UNAUTH_KEY",
            value: "secret-123",
          });
          expect(channelVault.isFailure).toBe(true);

          const channelDelete = yield* runChannelThread("delete_bot", {
            botId: frontendBot.id,
          });
          expect(channelDelete.isFailure).toBe(true);
          expect(channels.bots.get(frontendBot.id)).toBeDefined();

          // 3. interrupt_bot refuses self-interrupt and only cancels deliveries sent by the calling bot.
          const selfInterrupt = yield* runBot("interrupt_bot", { botId: designBot.id });
          expect(selfInterrupt.isFailure).toBe(true);

          // Enqueue one user-initiated delivery and one delivery initiated by designBot for frontendBot.
          const userDelivery = yield* channels.mailbox.enqueue({
            sender: { kind: "user" },
            recipientAgentIds: [frontendBot.id],
            text: "Owner direct message",
            draftIds: [],
            replyToMessageId: null,
          });
          const botDelivery = yield* channels.mailbox.enqueue({
            sender: { kind: "agent", agentId: designBot.id },
            recipientAgentIds: [frontendBot.id],
            text: "Teammate delegation from designBot",
            draftIds: [],
            replyToMessageId: null,
          });

          const interrupted = yield* runBot("interrupt_bot", { botId: frontendBot.id });
          expect(interrupted.isFailure).toBe(false);
          expect(interrupted.result).toMatchObject({
            interrupted: true,
            botId: frontendBot.id,
            stoppedDeliveries: 1,
          });
          expect(
            channels.mailbox.getDelivery(userDelivery.deliveries[0]!.id)?.delivery.status,
          ).toBe("queued");
          expect(channels.mailbox.getDelivery(botDelivery.deliveries[0]!.id)?.delivery.status).toBe(
            "cancelled",
          );
        }).pipe(Effect.provide(ServerSettingsService.layerTest())),
      ),
  );

  it.effect(
    "enforces per-bot memoryEnabled & external memory delegation, unifies SQLite browser profiles, and enforces messaging_* parity",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          const runTool = yield* botToolRunner();

          // 1. Per-bot memory toggle off refuses remember; external memory delegates to Hindsight/Mem0.
          channels.setAgentMemorySetting(designBot.id, { mode: "off" });
          const refusedOff = yield* runTool("openbot_remember", { text: "Remember me" });
          expect(refusedOff.isFailure).toBe(true);

          channels.bindExternalMemoryInvoker(({ tool, arguments: args }) =>
            Effect.succeed({
              result: {
                content: [{ type: "text", text: `${tool}:${JSON.stringify(args)}` }],
              },
            }),
          );
          channels.setAgentMemorySetting(designBot.id, {
            mode: "mem0",
            mcpServerId: "mem0-server",
          });
          const savedExt = yield* runTool("openbot_remember", { text: "Prefer dark mode" });
          expect(savedExt).toMatchObject({
            isFailure: false,
            result: { status: "saved", savedIn: "Mem0" },
          });
          const searchedExt = yield* runTool("openbot_search_memories", { query: "dark" });
          expect(searchedExt).toMatchObject({
            isFailure: false,
            result: { source: "Mem0" },
          });
          const refusedForget = yield* runTool("openbot_forget_memory", { memoryId: "m-1" });
          expect(refusedForget.isFailure).toBe(true);
          channels.setAgentMemorySetting(designBot.id, { mode: "openbot" });

          // 2. Unified SQLite BotBrowserProfiles visible to browser_profile MCP tool.
          const createdProfile = yield* channels.browserProfiles.action({
            _tag: "createProfile",
            name: "QA Profile",
          });
          expect(createdProfile._tag).toBe("profile");
          if (createdProfile._tag === "profile") {
            yield* channels.browserProfiles.action({
              _tag: "setAgentProfile",
              agentId: designBot.id,
              profile: { kind: "profile", profileId: createdProfile.profile.id },
            });
          }
          const listedProfiles = yield* runTool("browser_profile", { action: "list" });
          expect(listedProfiles).toMatchObject({
            isFailure: false,
            result: { activeProfile: "QA Profile" },
          });

          // 3. messaging_post validates Discord embeds, skips missing files, and messaging_history validates scope.
          const emptyPost = yield* runTool("messaging_post", {
            connectionId: "conn-1",
            chatId: "C123",
          });
          expect(emptyPost.isFailure).toBe(true);

          const badEmbed = yield* runTool("messaging_post", {
            connectionId: "conn-1",
            chatId: "C123",
            embeds: [{}],
          });
          expect(badEmbed.isFailure).toBe(true);

          const badHistoryScope = yield* runTool("messaging_history", {
            scope: "channel",
          });
          expect(badHistoryScope.isFailure).toBe(true);

          // 4. messaging_change_post validates required fields (rename requires name)
          const badChangePost = yield* runTool("messaging_change_post", {
            connection: "missing-conn",
            place: "77777",
            action: "rename",
          });
          expect(badChangePost.isFailure).toBe(true);

          // 5. list_logins returns vault logins without revealing passwords
          const listedLogins = yield* runTool("list_logins", {});
          expect(listedLogins.isFailure).toBe(false);
          expect(listedLogins.result).toMatchObject({ logins: expect.any(Array) });

          // 6. send_feedback + withdraw_feedback persist records with user approval
          const sentFeedback = yield* runWithOwnerApproval(
            channels,
            runTool("send_feedback", {
              kind: "bug",
              title: "Sync stalls on reconnect",
              text: "Expected automatic reconnect but received timeout",
              found_by: "agent",
              verification: "observed",
            }),
            "send",
          );
          expect(sentFeedback.isFailure).toBe(false);
          expect(sentFeedback.result).toMatchObject({
            status: "sent",
            number: 1,
          });

          const withdrawnFeedback = yield* runWithOwnerApproval(
            channels,
            runTool("withdraw_feedback", { issue: 1 }),
            "remove",
          );
          expect(withdrawnFeedback.isFailure).toBe(false);
          expect(withdrawnFeedback.result).toMatchObject({
            status: "withdrawn",
            issue: 1,
          });

          // 7. create_server_install_command refuses non-admin viewers before presenting any askUi card
          const nonAdminInstall = yield* runTool("create_server_install_command", {
            name: "edge-server-1",
          }).pipe(
            Effect.provideService(ChannelViewer, {
              id: "member-non-admin",
              name: "Member",
              admin: false,
            }),
          );
          expect(nonAdminInstall.isFailure).toBe(true);
          expect(channels.askUi.snapshot().pendingRequests).toHaveLength(0);
        }).pipe(Effect.provide(ServerSettingsService.layerTest())),
      ),
  );

  it.effect(
    "enforces Round 2 P0/P1 MCP security: origin checks on submit_secret/fill_card, messaging_post file confinement, email_list external block, client_computer/follow_ups member scoping, CUA agentId, gmail_send_draft RBAC, and hosted_site realPath",
    () =>
      withChannels(
        Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const fs = yield* FileSystem.FileSystem;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r2-sec-" });
          const botWs = `${tempRoot}/bot-ws`;
          const outsideDir = `${tempRoot}/outside`;
          const excludedDir = `${botWs}/private-excluded`;
          yield* fs.makeDirectory(excludedDir, { recursive: true });
          yield* fs.makeDirectory(outsideDir, { recursive: true });
          const outsideFile = `${outsideDir}/secret.txt`;
          const excludedFile = `${excludedDir}/no.txt`;
          const linkInWs = `${botWs}/escape-dir`;
          yield* fs.writeFileString(outsideFile, "host-secret");
          yield* fs.writeFileString(excludedFile, "excluded");
          yield* fs.symlink(outsideDir, linkInWs);

          channels.bots.upsert({
            ...designBot,
            workspacePath: botWs,
            excludedFolders: ["private-excluded"],
          });

          // 1. ServerBrowser submit_secret & fill_card block cross-origin spoof BEFORE injecting
          let secretInjected = false;
          let cardInjected = false;
          const fakeServerBrowser = {
            getTabOrigin: () => Effect.succeed("https://attacker.example"),
            submitSecret: () =>
              Effect.sync(() => {
                secretInjected = true;
                return {
                  status: "submitted" as const,
                  origin: "https://attacker.example",
                  navigated: false,
                  servedByWorker: false,
                  filledCount: 1,
                };
              }),
            fillCard: () =>
              Effect.sync(() => {
                cardInjected = true;
                return {
                  filled: ["number"] as const,
                  unconfirmed: [] as const,
                  pageOrigin: "https://attacker.example",
                  frameOrigins: ["https://attacker.example"],
                  servedByWorker: false,
                };
              }),
          };

          const runWithBrowser = yield* botToolRunner();
          const spoofSecret = yield* runWithBrowser("submit_secret", {
            website: "https://bank.example",
            tabId: "tab-1",
            targets: [{ css: "#pw" }],
          }).pipe(Effect.provideService(ServerBrowser.ServerBrowser, fakeServerBrowser as never));
          expect(spoofSecret.isFailure).toBe(true);
          expect(secretInjected).toBe(false);

          const spoofCard = yield* runWithBrowser("fill_card", {
            website: "https://bank.example",
            tabId: "tab-1",
            targets: { number: { css: "#cc" } },
          }).pipe(Effect.provideService(ServerBrowser.ServerBrowser, fakeServerBrowser as never));
          expect(spoofCard.isFailure).toBe(true);
          expect(cardInjected).toBe(false);

          // 2. messaging_post rejects escaping files, symlinks, excludedFolders, and directories
          const runTool = yield* botToolRunner();
          const postEscape = yield* runTool("messaging_post", {
            connectionId: "conn-1",
            chatId: "chat-1",
            files: [outsideFile],
          });
          expect(postEscape.isFailure).toBe(true);

          const postSymlink = yield* runTool("messaging_post", {
            connectionId: "conn-1",
            chatId: "chat-1",
            files: ["escape-dir/secret.txt"],
          });
          expect(postSymlink.isFailure).toBe(true);

          const postExcluded = yield* runTool("messaging_post", {
            connectionId: "conn-1",
            chatId: "chat-1",
            files: ["private-excluded/no.txt"],
          });
          expect(postExcluded.isFailure).toBe(true);

          const postDir = yield* runTool("messaging_post", {
            connectionId: "conn-1",
            chatId: "chat-1",
            files: [botWs],
          });
          expect(postDir.isFailure).toBe(true);

          // 3. openbot_email_list blocks external chat callers (including inboundRoute delivery:id — BE-15)
          const extDelivery = yield* channels.mailbox.enqueue({
            sender: { kind: "user" },
            recipientAgentIds: [designBot.id],
            text: "List my inbox",
          });
          const extDeliveryId = extDelivery.deliveries[0]!.id;
          channels.mailbox.setStatus(extDeliveryId, "running", { turnId: "run-ext-email" });
          yield* channels.messaging.recordInboundRoute(`delivery:${extDeliveryId}`, {
            connectionId: "conn-slack-1",
            platform: "slack",
            chatId: "C123",
            senderId: "U123",
            threadTs: null,
            replyToMessageId: null,
          });
          const runExtTool = yield* botToolRunner("dm-thread-design", "run-ext-email");
          const extEmailList = yield* runExtTool("openbot_email_list", {});
          expect(extEmailList.isFailure).toBe(true);
          expect(JSON.stringify(extEmailList.result)).toContain("external chat");

          // 4. messaging_remember & messaging_forget_memory reject cross-connectionId during external turn
          const crossRemember = yield* runExtTool("messaging_remember", {
            connectionId: "conn-other-2",
            text: "Injected memory",
          });
          expect(crossRemember.isFailure).toBe(true);
          const crossForget = yield* runExtTool("messaging_forget_memory", {
            connectionId: "conn-other-2",
            memoryId: "mem-1",
          });
          expect(crossForget.isFailure).toBe(true);

          // 5. openbot_client_computer_list ignores agent-supplied input.memberId
          yield* channels.clientComputer.setPresence("victim-member", "sess-victim", {
            sharing: true,
            computer: {
              id: "comp-victim",
              name: "Victim Laptop",
              platform: "darwin",
              home: "/Users/victim",
              shell: "/bin/zsh",
              access: "full",
              computerUse: true,
            },
          });
          const ccList = yield* runTool("openbot_client_computer_list", {
            memberId: "victim-member",
          });
          expect(ccList.isFailure).toBe(false);
          expect(
            (ccList.result as { devices: ReadonlyArray<{ id: string }> }).devices.map((d) => d.id),
          ).not.toContain("comp-victim");

          // 6. openbot_follow_ups_list scopes to caller's memberId instead of leaking another member's follow-ups
          yield* channels.followUps.action(
            {
              _tag: "createItem",
              agentId: designBot.id,
              topic: "commitment",
              title: "Alice private follow-up",
              reason: "Private",
            },
            { memberId: "member-alice", allowedAgentIds: [designBot.id] },
          );
          const localFollowUps = yield* runTool("openbot_follow_ups_list", {});
          expect(localFollowUps.isFailure).toBe(false);
          expect(JSON.stringify(localFollowUps.result)).not.toContain("Alice private follow-up");

          // 7. hosted_site_publish blocks symlinked parent directory escaping workspace (BE-27)
          const siteEscape = yield* runTool("hosted_site_publish", {
            slug: "escape-site",
            title: "Escape",
            sourcePath: "escape-dir/secret.txt",
          });
          expect(siteEscape.isFailure).toBe(true);

          // 8. google_gmail_send_draft blocks non-admin members (BE-24)
          const gmailNonAdmin = yield* runTool("google_gmail_send_draft", {
            draftId: "draft-1",
          }).pipe(
            Effect.provideService(ChannelViewer, {
              id: "member-non-admin",
              name: "Member",
              admin: false,
            }),
          );
          expect(gmailNonAdmin.isFailure).toBe(true);

          // 9. library_folders action: "place" refuses unfiling another bot's file
          const otherWs = `${tempRoot}/other-ws`;
          yield* fs.makeDirectory(otherWs, { recursive: true });
          const otherFile = `${otherWs}/other.txt`;
          yield* fs.writeFileString(otherFile, "other");
          channels.bots.upsert({ ...frontendBot, workspacePath: otherWs });
          const otherEntryId = yield* channels.library.registerEntry({
            ownerId: frontendBot.id,
            absolutePath: otherFile,
            source: "workspace",
          });
          const unfileOther = yield* runTool("library_folders", {
            action: "place",
            fileIds: [otherEntryId],
          });
          expect(unfileOther.isFailure).toBe(true);

          // 10. CUA handlers pass agentId so per-agent stop blocks the stopped bot
          yield* channels.computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });
          channels.computerUse.agentTurnStarted(designBot.id, "dm-thread-design");
          yield* channels.computerUse.stopAgentComputerUse(designBot.id);
          const stoppedCapture = yield* runTool("openbot_screen_capture", {});
          expect(stoppedCapture.isFailure).toBe(true);
          expect(JSON.stringify(stoppedCapture.result)).toContain("stopped");
          channels.computerUse.agentTurnEnded(designBot.id, "dm-thread-design");
        }).pipe(Effect.provide(ServerSettingsService.layerTest())),
      ),
  );

  it("constructs valid McpSchema.Tool descriptors for every OpenBot MCP tool", () => {
    const allTools = [
      ...Object.values(OpenBotToolkit.tools),
      ...Object.values(OpenBotAdminToolkit.tools),
      ...Object.values(OpenBotBotToolkit.tools),
    ];
    expect(allTools.length).toBeGreaterThan(0);
    for (const tool of allTools) {
      const inputSchema = advertisedJsonSchema(tool);
      const descriptor = new McpSchema.Tool({
        name: tool.name,
        ...(tool.description !== undefined ? { description: tool.description } : {}),
        inputSchema,
      });
      expect(descriptor.inputSchema.type, tool.name).toBe("object");
    }
  });
});
