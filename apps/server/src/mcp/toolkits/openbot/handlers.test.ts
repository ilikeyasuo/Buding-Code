import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Crypto from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { channelBrowserAllowed, OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import {
  actor,
  channelsAt,
  designBot,
  fakeThreads,
  listen,
  openChannel,
  startRunner,
} from "../../../openbot/OpenBotChannels.testkit.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { botLayer, callChannelTool } from "./handlers.ts";
import { OpenBotBotToolkit, OpenBotToolkit } from "./tools.ts";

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
    return yield* effect.pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          channelsAt(baseDir),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed({
                id,
                deletedAt: null,
                archivedAt: null,
                runtimeMode: "full-access",
                interactionMode: "default",
                activeRunId: "run-1",
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                pendingBackgroundTasks: [],
              } as never),
          }),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Crypto.layerWebCrypto)));

const botToolRunner = Effect.gen(function* () {
  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("env-local"),
    capabilities: new Set(),
    issuedAt: 0,
    requestNamespace: "test",
    thread: {
      threadId: ThreadId.make("dm-thread-design"),
      providerSessionId: "sess-1",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    },
    client: undefined,
    openbotBotId: designBot.id,
    openbotRunId: "run-design",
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

          const runTool = yield* botToolRunner;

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

        const runTool = yield* botToolRunner;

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
});
