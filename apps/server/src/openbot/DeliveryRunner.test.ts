import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { idleDeliveryPort } from "./channelHooks.ts";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import {
  MessageId,
  ThreadId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { makeBotMemoryReviews } from "./BotMemoryReviews.ts";
import { makeBotMessaging } from "./BotMessaging.ts";
import { ChannelThreadError } from "./ChannelThreads.ts";
import { makeDeliveryRunner } from "./DeliveryRunner.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import {
  actor,
  channelsAt,
  designBot,
  fakeThreads,
  listen,
  openChannel,
  startRunner,
} from "./OpenBotChannels.testkit.ts";

describe("DeliveryRunner", () => {
  it.effect(
    "keeps a workflow approval and bot answer across a restart without resending the step",
    () =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const threads = fakeThreads();
        const workflowId = yield* Effect.scoped(
          Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            channels.bots.upsert(designBot);
            const { until } = yield* listen();
            const act = channels.workflows.action(channels.webhooks);
            const created = yield* act({ _tag: "create", title: "Release notes" });
            if (created._tag != "created") throw new Error("Missing workflow");
            const id = created.workflowId;
            const { revision } = yield* channels.workflows.detail(id);
            const graph = {
              nodes: [
                {
                  id: "topic",
                  kind: "prompt",
                  at: { x: 0, y: 0 },
                  fields: { text: "Feature list" },
                },
                {
                  id: "review",
                  kind: "agent",
                  at: { x: 300, y: 0 },
                  fields: { agentId: designBot.id, task: "Draft summary" },
                },
                {
                  id: "gate",
                  kind: "approval",
                  at: { x: 600, y: 0 },
                  fields: { question: "Publish?" },
                },
                {
                  id: "result",
                  kind: "output",
                  at: { x: 900, y: 0 },
                  fields: { target: "notify" },
                },
              ],
              edges: [
                { id: "a", from: "topic", to: "review", type: "text" },
                { id: "b", from: "review", to: "gate", type: "text" },
                { id: "c", from: "gate", to: "result", type: "text" },
              ],
              strokes: [],
            } as const;
            const save = { _tag: "save", workflowId: id, baseRevision: revision, graph } as const;
            expect((yield* act(save))._tag).toBe("saved");
            expect(
              (yield* act({ ...save, graph: { nodes: [], edges: [], strokes: [] } }))._tag,
            ).toBe("conflict");
            const start = { _tag: "start", workflowId: id, requestId: "release-01" } as const;
            yield* act(start);
            yield* act(start);
            const turn = yield* Queue.take(threads.startedTurns);
            expect(turn.prompt).toContain("Feature list");
            expect(turn.prompt).toContain("Draft summary");
            threads.finish(turn.turnId, "Approved changes");
            yield* until(
              () =>
                channels.database.connection
                  .prepare("SELECT 1 FROM workflow_runs WHERE status='approval'")
                  .get() != null,
            );
            expect((yield* channels.workflows.list).notice?.kind).toBe("approval");
            return id;
          }).pipe(Effect.provide(channelsAt(root))),
        );
        yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { until } = yield* listen();
          const { workflows } = channels;
          const page = yield* workflows.runs(workflowId);
          expect(page.runs).toHaveLength(1);
          const gate = page.runs[0]?.steps.find((s) => s.status == "approval");
          if (!gate) throw new Error("Missing approval");
          expect(page.runs[0]?.steps.find((s) => s.nodeId == "review")?.output).toBe(
            "Approved changes",
          );
          yield* workflows.action(channels.webhooks)({
            _tag: "decide",
            stepId: gate.id,
            approved: true,
          });
          yield* until(
            () =>
              channels.database.connection
                .prepare("SELECT 1 FROM workflow_runs WHERE status='done'")
                .get() != null,
          );
          expect((yield* workflows.list).notice?.text).toContain("Approved changes");
          expect(yield* Queue.size(threads.startedTurns)).toBe(0);
          const info = yield* workflows.detail(workflowId);
          expect(info.versions.length).toBeGreaterThan(0);
        }).pipe(Effect.provide(channelsAt(root)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "routes a routine answer through a fork and join once and stops undispatched steps",
    () =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const threads = fakeThreads();
        yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { until } = yield* listen();
          const { bots, agentRoutines, flows } = channels;
          const flow = flows.runtime;
          const owner = designBot.id;
          bots.upsert(designBot);
          for (const id of ["left", "right", "review"])
            bots.upsert({ ...designBot, id, projectId: "project-" + id, name: id });
          const routine = agentRoutines.create({
            agentId: owner,
            name: "Check",
            instruction: "Start.",
            active: true,
            timezone: "UTC",
            schedule: { kind: "daily", time: "10:30" },
          });
          const routineId = routine.id;
          const connect = (fromAgentId: string, toAgentId: string) =>
            flow.connect({
              fromAgentId,
              toAgentId,
              routineId,
              instruction: "Step for " + toAgentId,
            });
          const left = yield* connect(owner, "left");
          yield* connect(owner, "right");
          yield* connect("left", "review");
          yield* connect("right", "review");
          yield* connect("review", "left").pipe(Effect.flip);
          yield* connect(owner, "right").pipe(Effect.flip);
          yield* agentRoutines.test(owner, routineId);
          const origin = yield* Queue.take(threads.startedTurns);
          threads.finish(origin.turnId, "First answer");
          const a = yield* Queue.take(threads.startedTurns);
          const b = yield* Queue.take(threads.startedTurns);
          expect(a.prompt).toContain("First answer");
          expect(b.prompt).toContain("First answer");
          threads.finish(a.turnId, "A");
          threads.finish(b.turnId, "B");
          const last = yield* Queue.take(threads.startedTurns);
          expect(last.prompt).toContain("Step for review");
          expect(last.prompt).toContain("answered:\n\nA");
          expect(last.prompt).toContain("answered:\n\nB");
          threads.finish(last.turnId, "Approved");
          yield* until(
            () =>
              channels.database.connection
                .prepare("SELECT 1 FROM routine_flow_steps WHERE output = 'Approved'")
                .get() != null,
          );
          yield* flows.sweep();
          const canvas = yield* flow.canvas("review");
          expect(canvas.routines[0]?.steps).toHaveLength(4);
          expect(canvas.routines[0]?.steps.every((step) => step.status == "succeeded")).toBe(true);
          expect(
            channels.database.connection.prepare("SELECT * FROM t3_routine_answers").all(),
          ).toHaveLength(0);
          expect(yield* Queue.size(threads.startedTurns)).toBe(0);
          yield* flow.disconnect({ linkId: left.id });
          expect((yield* flow.canvas(owner)).links).toHaveLength(2);
          yield* agentRoutines.test(owner, routineId);
          const next = yield* Queue.take(threads.startedTurns);
          const runId = agentRoutines.listRuns(owner, routineId)[0]!.id;
          yield* flow.stopRun({ runId, routineId });
          threads.finish(next.turnId, "Too late");
          yield* until(() => channels.mailbox.unfinished().length == 0);
          yield* flows.sweep();
          expect(agentRoutines.run(runId)?.status).toBe("cancelled");
          expect(
            (yield* flow.canvas(owner)).routines[0]?.steps.every(
              (step) => step.status == "skipped" || step.status == "cancelled",
            ),
          ).toBe(true);
          expect(yield* Queue.size(threads.startedTurns)).toBe(0);
        }).pipe(Effect.provide(channelsAt(root)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "runs scheduled bot instructions once, reconciles the result and respects a pause",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const threads = fakeThreads();
        yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { agentRoutines: routines, bots } = channels;
          const { until } = yield* listen();
          bots.upsert(designBot);
          const agentId = designBot.id;
          const at = (iso: string) => DateTime.toDateUtc(DateTime.makeUnsafe(iso));
          const routine = routines.create(
            {
              agentId,
              name: "News",
              instruction: "Report on recent changes.",
              active: true,
              timezone: "Asia/Shanghai",
              schedule: { kind: "daily", time: "09:00" },
            },
            at("2026-01-01T00:00:00Z"),
          );
          const now = at("2026-01-01T01:00:00Z");
          yield* routines.processDue(now);
          yield* routines.processDue(now);
          const work = yield* Queue.take(threads.startedTurns);
          expect(work.prompt).toEqual(routine.instruction);
          const runs = () => routines.listRuns(agentId, routine.id);
          yield* until(() => runs()[0]?.status == "running");
          const id = channels.mailbox.unfinished()[0]!.delivery.id;
          const scheduled = routines.prompt(designBot, work.threadId, work.turnId, id);
          expect(scheduled).toContain("Run type: scheduled run");
          expect(scheduled).toContain("routine_no_update");
          expect(scheduled).toContain("Asia/Shanghai");
          expect(scheduled).toContain(routine.instruction);
          expect(routines.prompt(designBot, "unrelated", work.turnId, id)).toBeNull();
          expect(
            routines.prompt({ id: "another-bot", name: "Another" }, work.threadId, work.turnId, id),
          ).toBeNull();
          threads.finish(work.turnId, "Reported");
          yield* until(() => runs()[0]?.status == "succeeded");
          expect(runs()).toHaveLength(1);
          routines.update({ agentId, routineId: routine.id, active: false }, now);
          yield* routines.processDue(at("2026-01-02T01:00:00Z"));
          expect(runs()).toHaveLength(1);
          yield* routines.test(agentId, routine.id);
          const manual = yield* Queue.take(threads.startedTurns);
          yield* until(() => runs().some((run) => run.status == "running"));
          const manualId = channels.mailbox.unfinished()[0]!.delivery.id;
          expect(routines.prompt(designBot, manual.threadId, manual.turnId, manualId)).toContain(
            "Run type: manual Test run",
          );
          expect(routines.prompt(designBot, work.threadId, work.turnId, id)).toBeNull();
          threads.finish(manual.turnId, "Reported again");
          yield* until(() => runs().every((run) => run.status == "succeeded"));
          expect(runs()).toHaveLength(2);
          routines.delete(agentId, routine.id);
          expect(routines.list(agentId)).toEqual([]);
        }).pipe(Effect.provide(channelsAt(root)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "installs a reviewed GitHub commit and keeps it separate from editable local skills",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const workspacePath = yield* fs.makeTempDirectoryScoped();
        const sha = "a".repeat(40);
        const skill =
          "---\nname: review-notes\ndescription: Review notes.\n---\nRead the notes carefully.";
        const repo = "https://api.github.com/repos/example/team";
        const upstream: typeof globalThis.fetch = async (url) => {
          switch (String(url)) {
            case repo + "/commits/HEAD":
              return Response.json({ sha });
            case repo + "/git/trees/" + sha + "?recursive=1":
              return Response.json({
                tree: [{ type: "blob", path: "SKILL.md", size: skill.length }],
              });
            case "https://raw.githubusercontent.com/example/team/" + sha + "/SKILL.md":
              return new Response(skill);
            default:
              return new Response(null, { status: 404 });
          }
        };
        yield* Effect.gen(function* () {
          const { bots, skills } = yield* OpenBotChannels;
          bots.upsert({ ...designBot, workspacePath });
          const botId = designBot.id;
          const snapshot = Stream.runHead(skills.live(botId)).pipe(Effect.map(Option.getOrThrow));
          const source = yield* skills.github("https://github.com/example/team");
          const skillId = source.skills[0]!.id;
          expect(skillId).toContain(sha);
          expect((yield* snapshot).skills).toEqual([]);
          yield* skills.change({ botId, change: { _tag: "github", skillId } });
          expect((yield* snapshot).skills[0]).toMatchObject({
            id: skillId,
            github: true,
            installed: { enabled: true },
          });
          yield* skills.change({ botId, change: { _tag: "enable", skillId, enabled: false } });
          expect((yield* snapshot).skills[0]?.installed?.enabled).toBe(false);
          yield* skills.change({ botId, change: { _tag: "uninstall", skillId } });
          expect((yield* snapshot).skills).toEqual([]);
        }).pipe(
          Effect.provide(channelsAt(root)),
          Effect.provideService(FetchHttpClient.Fetch, upstream),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect.each(["ask", "automatic", "off"] as const)(
    "learns local skills in %s mode and preserves revision history",
    (mode) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-" });
        const workspacePath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-" });
        const calls: string[] = [];
        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const { skills, bots } = channels;
          const botId = designBot.id;
          bots.upsert({ ...designBot, workspacePath });
          const dm = ThreadId.make("private");
          const messages = [
            {
              id: "question",
              turnId: "3",
              author: "user" as const,
              text: "Use four spaces.",
              createdAt: "2026-01-02T00:00:00Z",
              status: "completed" as const,
            },
          ];
          channels.runWith({
            ...idleDeliveryPort,
            reviewChat: (thread) => Effect.succeed(thread == dm ? messages : null),
          });
          const read = () => skills.live(botId).pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          const input = yield* skills.input(botId, dm);
          if (mode == "off") {
            expect(input).toBeUndefined();
            return;
          }
          expect(input?.automatic).toBe(mode == "automatic");
          const reviews = yield* makeBotMemoryReviews(channels, {
            ...fakeThreads().service,
            botChatProject: () => Effect.succeed(ProjectId.make(designBot.projectId)),
            reviewChat: () => Effect.succeed(messages),
          });
          for (let turn = 1; turn <= 10; turn++)
            yield* reviews.turnEnded({ threadId: dm, id: String(turn), status: "completed" });
          yield* skills.live(botId).pipe(
            Stream.filter((state) => state.skills.length + state.suggestions.length > 0),
            Stream.runHead,
          );
          if (mode == "ask") {
            const state = yield* read();
            expect(state.skills).toHaveLength(0);
            expect(calls).toHaveLength(1);
            const suggestionId = state.suggestions[0]!.id;
            expect(skills.suggestion(botId, dm)?.id).toBe(suggestionId);
            expect(skills.suggestion(botId, ThreadId.make("other"))).toBeUndefined();
            yield* skills.change({ botId, change: { _tag: "decide", suggestionId, accept: true } });
            yield* skills
              .change({ botId, change: { _tag: "decide", suggestionId, accept: true } })
              .pipe(Effect.flip);
          }
          expect(calls).toHaveLength(2);
          expect((yield* skills.input(botId, dm))?.earlierSuggestions).toEqual([
            "Indent with four spaces.",
          ]);
          expect((yield* skills.input(botId, ThreadId.make("other")))?.earlierSuggestions).toEqual(
            [],
          );
          const state = yield* read();
          expect(state.suggestions).toHaveLength(0);
          expect(skills.suggestion(botId, dm)).toBeUndefined();
          const skillId = state.skills[0]!.id;
          expect(state.skills[0]?.installed).toMatchObject({ version: 1, enabled: true });
          const file = workspacePath + "/.agents/skills/indentation/SKILL.md";
          expect(yield* fs.readFileString(file)).toContain("Use four spaces.");
          yield* skills.change({ botId, change: { _tag: "enable", skillId, enabled: false } });
          expect(yield* fs.exists(file)).toBe(false);
          yield* skills.change({ botId, change: { _tag: "enable", skillId, enabled: true } });
          expect(yield* fs.exists(file)).toBe(true);
          yield* skills.change({ botId, change: { _tag: "uninstall", skillId } });
          expect((yield* read()).skills[0]?.installed).toBeNull();
          yield* skills.change({ botId, change: { _tag: "install", skillId, version: 1 } });
          expect(yield* fs.exists(file)).toBe(true);
          const update = {
            _tag: "revise",
            skillId,
            version: 1,
            description: "Indenting",
            instructions: "Use two spaces.",
          } as const;
          yield* skills.change({ botId, change: update });
          yield* skills.change({ botId, change: update }).pipe(Effect.flip);
          expect((yield* skills.text({ skillId, version: 1 })).instructions).toContain(
            "Use four spaces.",
          );
          expect(yield* fs.readFileString(file)).toContain("Use two spaces.");
        }).pipe(
          Effect.provide(
            channelsAt(
              baseDir,
              { openbotSkillLearning: mode, openbotMemoryReviewInterval: 10 },
              [],
              {
                generateTranscriptionPostProcessing: ({ prompt }) => {
                  calls.push(prompt);
                  if (calls.length == 1)
                    return Effect.succeed({
                      transcription: JSON.stringify({
                        operations: [],
                        skill: {
                          action: "create",
                          name: "indentation",
                          message: "Indent with four spaces.",
                          signal: "correction",
                        },
                      }),
                    });
                  return Effect.succeed({
                    transcription: JSON.stringify({
                      description: "Formatting",
                      instructions: "Use four spaces.",
                    }),
                  });
                },
              },
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("reviews idle DMs once, skipping channel turns and protecting manual memories", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-review-" });
      const calls: string[] = [];
      let manualId = "";
      yield* Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        channels.bots.upsert(designBot);
        const manual = channels.botMemories.actions.create({
          agentId: designBot.id,
          text: "Never edit this",
        });
        manualId = manual.id;
        const dm = ThreadId.make("private");
        const reviews = yield* makeBotMemoryReviews(channels, {
          ...fakeThreads().service,
          botChatProject: () => Effect.succeed(ProjectId.make(designBot.projectId)),
          reviewChat: () =>
            Effect.succeed([
              {
                id: "question",
                turnId: "3",
                author: "user" as const,
                text: "I prefer quiet rooms",
                createdAt: "2026-01-02T00:00:00Z",
                status: "completed" as const,
              },
            ]),
        });
        const finish = (id: string, threadId = dm) =>
          reviews.turnEnded({ threadId, id, status: "completed" });
        yield* finish("1");
        yield* finish("2");
        yield* finish("2");
        yield* finish("channel", ThreadId.make("openbot:work"));
        yield* TestClock.adjust("16 minutes");
        expect(calls).toHaveLength(0);
        yield* finish("3");
        yield* TestClock.adjust("15 minutes");
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("I prefer quiet rooms");
        expect(
          channels.botMemories
            .list(designBot.id)
            .map((memory) => memory.text)
            .sort(),
        ).toEqual(["Never edit this", "Prefers quiet rooms"]);
        yield* finish("4");
        yield* finish("5");
        yield* finish("6");
        yield* TestClock.adjust("15 minutes");
        expect(calls).toHaveLength(1);
      }).pipe(
        Effect.provide(
          channelsAt(baseDir, undefined, [], {
            generateTranscriptionPostProcessing: ({ prompt }) => {
              calls.push(prompt);
              return Effect.succeed({
                transcription: `{"operations":[{"type":"forget","memoryId":"${manualId}"},{"type":"add","inclusion":"searchable","text":"Prefers quiet rooms"}]}`,
              });
            },
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "direct messages deliver a result once to the sender's own thread without a channel",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-message-" });
        const threads = fakeThreads();
        yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const sender = {
            ...designBot,
            id: "writing",
            projectId: "project-writing",
            name: "Writer",
            workspacePath: baseDir,
          };
          channels.bots.upsert(sender);
          channels.bots.upsert(designBot);
          channels.botMemories.createWithInclusion(sender.id, "Always reply briefly.", "essential");
          expect(channels.memoriesForProject(sender.projectId)).toContain("Always reply briefly.");
          expect(channels.memoriesForProject(designBot.projectId)).toBeNull();
          yield* fs.writeFileString(baseDir + "/brief.txt", "Design request");
          expect(
            yield* channels
              .sendMessage(sender.id, "dm-original", {
                recipientAgentIds: [designBot.id, designBot.id],
                text: "Design this",
              })
              .pipe(Effect.flip),
          ).toContain("Duplicate recipients");
          const receipt = yield* channels.sendMessage(sender.id, "dm-original", {
            recipientAgentIds: [designBot.id],
            text: "Design this",
            paths: ["brief.txt"],
          });
          expect(receipt.deliveries).toHaveLength(1);
          const work = yield* Queue.take(threads.startedTurns);
          expect(work.prompt).toContain(receipt.messageId);
          expect([...threads.turns.values()][0]?.attachments[0]?.name).toBe("brief.txt");
          threads.finish(work.turnId, "Design complete");
          const result = yield* Queue.take(threads.startedTurns);
          expect(result.threadId).toBe("dm-original");
          expect(result.prompt).toContain("Design complete");
          expect(result.prompt).toContain(receipt.messageId);
          expect(result.prompt).toContain('"expectsReply":false');
          threads.finish(result.turnId, "Received");
          expect(channels.service.store.list(actor.id)).toEqual([]);
          expect(
            yield* channels
              .sendMessage(sender.id, "dm-original", {
                recipientAgentIds: [designBot.id],
                text: "forged reply",
                replyToMessageId: receipt.messageId,
              })
              .pipe(Effect.flip),
          ).toContain("sender of a message");
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("teammate replies stay in their original thread and share the bot's task limit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-inbox-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        const { bots, mailbox, sendMessage } = channels;
        const writer = { ...designBot, id: "writer", projectId: "project-writer", name: "Writer" };
        const editor = { ...designBot, id: "editor", projectId: "project-editor", name: "Editor" };
        bots.upsert(writer);
        bots.upsert(editor);
        bots.upsert({ ...designBot, taskLimit: 1 });
        const request = yield* sendMessage(writer.id, "original", {
          recipientAgentIds: [designBot.id, editor.id],
          text: "Review this",
        });
        expect(request.deliveries).toHaveLength(2);
        const first = yield* Queue.take(threads.startedTurns);
        const second = yield* Queue.take(threads.startedTurns);
        const design = mailbox.receivedMessage(designBot.id, request.messageId);
        const review = first.threadId == design?.taskId ? first : second;
        const edit = first == review ? second : first;
        const notice = yield* sendMessage(writer.id, "other", {
          recipientAgentIds: [designBot.id],
          text: "Just FYI",
          expectsReply: false,
        });
        yield* sendMessage(designBot.id, review.threadId, {
          recipientAgentIds: [writer.id],
          text: "Looks good",
        });
        const reply = yield* Queue.take(threads.startedTurns);
        expect(reply.threadId).toBe("original");
        expect(reply.prompt).toContain(request.messageId);
        expect(mailbox.receivedMessage(designBot.id, notice.messageId)?.delivery.status).toBe(
          "queued",
        );
        expect(
          yield* sendMessage(designBot.id, review.threadId, {
            recipientAgentIds: [writer.id],
            text: "Again",
            replyToMessageId: ` "${request.messageId}" `,
          }).pipe(Effect.flip),
        ).toContain("already has a reply");
        threads.finish(review.turnId, "Do not send this twice");
        const info = yield* Queue.take(threads.startedTurns);
        expect(info.prompt).toContain("Just FYI");
        threads.finish(info.turnId, "No reply requested");
        threads.finish(edit.turnId, "Edited");
        threads.finish(reply.turnId, "Received");
        const last = yield* Queue.take(threads.startedTurns);
        expect(last.threadId).toBe("original");
        expect(last.prompt).toContain("Edited");
        expect(mailbox.queuedDeliveryIds(writer.id)).toEqual([]);
        threads.finish(last.turnId, "Done");
      }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a mention runs one turn and the reply lands in the channel", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const replies = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          yield* openChannel();
          const turn = yield* Deferred.await(threads.started);
          const { service } = yield* OpenBotChannels;
          const { until } = yield* listen();
          yield* Queue.offer(threads.updates, {
            type: "assistant_message",
            threadId: turn.threadId,
            runId: turn.turnId,
            messageId: `${turn.turnId}:reply`,
            text: "Settings page",
            streaming: true,
            startedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
          } as OrchestrationV2TurnItem);
          yield* until(() =>
            service.store
              .messages("channel-1")
              .some(
                (entry) =>
                  entry.message.status === "streaming" && entry.message.text === "Settings page",
              ),
          );
          threads.finish(turn.turnId, "Settings page draft: two columns.");
          return yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(replies.map((entry) => [entry.author.name, entry.message.text])).toEqual([
          ["Dana", "Settings page draft: two columns."],
        ]);
        expect([...threads.turns.values()].map((turn) => turn.prompt)).toEqual([
          expect.stringContaining("draft the settings page"),
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a result note stays classified after completion, ordinary work notes do not", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      yield* Effect.gen(function* () {
        const { service, turns } = yield* OpenBotChannels;
        const note = service.hooks.channelNote!;
        const observe = (ordinal: number, messageId: string) =>
          turns.observe("turn", {
            type: "assistant_message",
            messageId,
            phase: "commentary",
            text: "Progress",
            streaming: false,
            ordinal,
          } as OrchestrationV2TurnItem);
        observe(1, "first");
        expect(note("turn", "first:narration:0")).toBe("pending");
        turns.observe("turn", { type: "command_execution", ordinal: 2 } as OrchestrationV2TurnItem);
        expect(note("turn", "first:narration:0")).toBe("running");
        observe(3, "second");
        turns.observe("turn", {
          type: "dynamic_tool",
          toolName: "execute",
          input: { code: "await tools.channel_result({text:'done'})" },
          ordinal: 4,
        } as OrchestrationV2TurnItem);
        turns.finish("turn", "completed");
        expect(note("turn", "second:narration:0")).toBe("result");
        expect(note("turn", "first:narration:0")).toBeNull();
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "simultaneous local messages wait for one bot chat even before it has a thread id",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        yield* Effect.gen(function* () {
          const threads = fakeThreads();
          const release = threads.holdStarts();
          const { channels, runner } = yield* startRunner(threads);
          channels.bots.upsert(designBot);
          const post = (text: string) =>
            channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text,
              localScript: true,
            });
          yield* post("one");
          yield* runner.scan;
          yield* Deferred.await(threads.entered);
          const second = (yield* post("two")).deliveries[0]!;
          yield* runner.scan;
          expect(channels.mailbox.getDelivery(second.id)?.delivery.status).toBe("queued");
          yield* release;
          const firstTurn = yield* Queue.take(threads.startedTurns);
          expect(firstTurn.prompt).toBe("one");
          threads.finish(firstTurn.turnId, "first answer");
          const secondTurn = yield* Queue.take(threads.startedTurns);
          expect(secondTurn.prompt).toBe("two");
          threads.finish(secondTurn.turnId, "second answer");
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("the same delivery never starts two turns", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        yield* Effect.gen(function* () {
          const { runner } = yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          const release = threads.holdStarts();
          yield* openChannel();
          yield* Deferred.await(threads.entered);
          yield* Effect.all([runner.scan, runner.scan, runner.recover()], {
            concurrency: "unbounded",
          });
          yield* release;
          const turn = yield* Deferred.await(threads.started);
          threads.finish(turn.turnId, "Settings page draft.");
          yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(threads.startCalls()).toBe(1);
        expect(threads.turns.size).toBe(1);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a turn T3 loses fails its channel task instead of running forever", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const tasks = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { taskFailed } = yield* listen();
          yield* openChannel();
          const turn = yield* Deferred.await(threads.started);
          threads.lose(turn.turnId, "The thread was deleted.");
          yield* taskFailed;
          return channels.mailbox.unfinished();
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(tasks).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("restart mid-turn does not repeat work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const turn = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { turnRunning } = yield* listen();
          yield* openChannel();
          yield* turnRunning;
          return yield* Deferred.await(threads.started);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        const replies = yield* Effect.gen(function* () {
          const { replyLanded } = yield* listen();
          yield* startRunner(threads);
          threads.finish(turn.turnId, "Settings page draft after the restart.");
          return yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(threads.startCalls()).toBe(1);
        expect(replies.map((entry) => entry.message.text)).toEqual([
          "Settings page draft after the restart.",
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a correction while the bot works goes into its running turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const steer = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { turnRunning } = yield* listen();
          yield* openChannel();
          yield* turnRunning;
          const { service } = yield* OpenBotChannels;
          yield* service.command(
            {
              type: "send",
              operationId: "send-correction",
              channelId: "channel-1",
              text: "@Dana make it three columns instead",
              recipientAgentId: null,
              replyToMessageId: null,
              attachmentDraftIds: [],
            },
            actor,
          );
          return yield* Deferred.await(threads.steered);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(threads.released).toEqual([{ threadId: "t3-thread-1", turnId: "t3-run-1" }]);
        expect(steer.threadId).toBe("t3-thread-1");
        expect(steer.text).toContain("three columns");
        expect(threads.startCalls()).toBe(1);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  const send = (operationId: string, text: string) =>
    Effect.gen(function* () {
      const { service } = yield* OpenBotChannels;
      yield* service.command(
        {
          type: "send",
          operationId,
          channelId: "channel-1",
          text,
          recipientAgentId: null,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        actor,
      );
    });
  const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };

  it.effect("deleting a channel waits for its starting turn and forgets only its work thread", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        const release = threads.holdStarts();
        yield* openChannel();
        yield* Deferred.await(threads.entered);
        const starting = channels.mailbox.unfinished()[0]!;
        const settling = yield* channels.service.hooks.settleUnconfirmedStart!(
          starting.delivery.id,
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        expect(settling.pollUnsafe()).toBeUndefined();
        const deleting = yield* channels.service
          .deleteChannel("channel-1")
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* release;
        yield* Fiber.join(settling);
        yield* Fiber.join(deleting);
        expect(threads.removed).toEqual(["t3-thread-1"]);
        expect(channels.links.all()).toEqual([]);
        expect(channels.service.store.exists("channel-1")).toBe(false);
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a new mention grants just that bot one attempt before the account resets", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        yield* openChannel("channel-1", { quiet: true });
        channels.limits.limit(channels.bots.profile(designBot.id)!.modelSelection!, 60_000);
        yield* send("retry", "@Dana retry now");
        const turn = yield* Queue.take(threads.startedTurns);
        expect(channels.limits.choose(channels.bots.profile(designBot.id)!)._tag).toBe("held");
        threads.limit(turn.turnId, "1970-01-01T00:01:00.000Z");
        const { until } = yield* listen();
        yield* until(() =>
          channels.service.store
            .assignments("channel-1")
            .some((assignment) => assignment.state === "interrupted"),
        );
        expect(threads.startCalls()).toBe(1);
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a skip-policy routine cancels at the limit without queuing a later retry", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        yield* openChannel("channel-1", { quiet: true });
        const routine = channels.routines.create({
          channelId: "channel-1",
          name: "Digest",
          instruction: "@Dana give a daily digest",
          active: true,
          timezone: "UTC",
          schedule: { kind: "daily", time: "09:00" },
          limitPolicy: "skip",
        });
        channels.limits.limit(channels.bots.profile(designBot.id)!.modelSelection!, 60_000);
        const skipped = yield* channels.routines.test("channel-1", routine.id);
        expect(skipped.status).toBe("cancelled");
        expect(channels.service.store.tasks("channel-1")).toEqual([]);
        yield* TestClock.adjust("61 seconds");
        const { until } = yield* listen();
        const running = yield* channels.routines.test("channel-1", routine.id);
        const turn = yield* Queue.take(threads.startedTurns);
        threads.limit(turn.turnId, "1970-01-01T00:02:00.000Z");
        yield* until(() => channels.service.store.tasks("channel-1")[0]?.state === "cancelled");
        expect(
          channels.routines
            .listRuns("channel-1", routine.id)
            .find((entry) => entry.id === running.id)?.status,
        ).toBe("cancelled");
        yield* TestClock.adjust("61 seconds");
        expect(threads.startCalls()).toBe(1);
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a bot at its usage limit runs the task again on its first backup model", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const replies = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          yield* openChannel();
          channels.bots.upsert({
            ...designBot,
            backupModels: { automatic: true, order: [codex] },
          });
          const first = yield* Queue.take(threads.startedTurns);
          threads.limit(first.turnId, "2026-12-11T05:00:00.000Z");
          const second = yield* Queue.take(threads.startedTurns);
          threads.finish(second.turnId, "Settings page draft, on the backup.");
          return yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(replies.map((entry) => entry.message.text)).toEqual([
          "Usage limit reached. Switched to gpt-5.5.",
          "Settings page draft, on the backup.",
        ]);
        expect([...threads.turns.values()].map((turn) => turn.modelSelection?.model)).toEqual([
          "claude-haiku-5-5",
          "gpt-5.5",
        ]);
        expect(threads.kept).toEqual([{ turnId: "t3-run-1", resetAt: "2026-12-11T05:00:00.000Z" }]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "a teammate request can continue on another model of the same account across a restart",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-quota-" });
        const threads = fakeThreads();
        const backup = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-5-5",
        };
        yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          channels.bots.upsert({
            ...designBot,
            backupModels: { automatic: true, order: [backup] },
          });
          channels.bots.upsert({ ...designBot, id: "writer", projectId: "project-writer" });
          yield* channels.sendMessage("writer", "dm", {
            recipientAgentIds: [designBot.id],
            text: "Draft",
            expectsReply: false,
          });
          const turn = yield* Queue.take(threads.startedTurns);
          threads.limit(turn.turnId, "1970-01-01T00:01:00.000Z");
          const retry = yield* Queue.take(threads.startedTurns);
          expect(retry.threadId).toBe(turn.threadId);
          expect([...threads.turns.values()].at(-1)?.modelSelection).toEqual(backup);
          threads.finish(retry.turnId, "Finished on a backup");
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        yield* Effect.gen(function* () {
          const { bots, limits } = yield* OpenBotChannels;
          const profile = bots.profile(designBot.id)!;
          expect(limits.choose(profile)).toMatchObject({ _tag: "backup", selection: backup });
          expect(limits.choose({ ...profile, modelSelection: backup })._tag).toBe("own");
          yield* TestClock.adjust("61 seconds");
          expect(limits.choose(profile)._tag).toBe("own");
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("without a backup, a limited task waits for the limit to end and runs again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const result = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { replyLanded, until } = yield* listen();
          yield* openChannel();
          const first = yield* Queue.take(threads.startedTurns);
          threads.limit(first.turnId, "1970-01-01T00:01:00.000Z");
          yield* until(
            () =>
              channels.service.store
                .assignments("channel-1")
                .some((assignment) => assignment.state === "interrupted") &&
              channels.service.store.tasks("channel-1").every((task) => task.state === "queued"),
          );
          const startsWhileLimited = threads.startCalls();
          yield* TestClock.adjust("61 seconds");
          const second = yield* Queue.take(threads.startedTurns);
          threads.finish(second.turnId, "Settings page draft after the limit.");
          return { startsWhileLimited, replies: yield* replyLanded };
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(result.startsWhileLimited).toBe(1);
        expect(result.replies.map((entry) => entry.message.text)).toEqual([
          "Settings page draft after the limit.",
        ]);
        expect([...threads.turns.values()].map((turn) => turn.modelSelection?.model)).toEqual([
          "claude-haiku-5-5",
          "claude-haiku-5-5",
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "the same conversation gets only new messages, and all of them after a compaction",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
          const threads = fakeThreads();

          const prompts = yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            const settled = (count: number) =>
              until(
                () =>
                  channels.service.store
                    .tasks("channel-1")
                    .filter((task) => task.state === "completed").length >= count,
              );
            yield* openChannel();
            const first = yield* Queue.take(threads.startedTurns);
            threads.finish(first.turnId, "Settings page draft.");
            yield* settled(1);
            yield* send("send-footer", "@Dana now add a footer");
            const second = yield* Queue.take(threads.startedTurns);
            threads.finish(second.turnId, "Footer added.");
            yield* settled(2);
            threads.sessions.set(first.threadId, {
              key: `${first.threadId}|provider-thread|1`,
              instanceId: "claudeAgent",
              contextTokens: null,
            });
            yield* send("send-header", "@Dana and a header");
            const third = yield* Queue.take(threads.startedTurns);
            return [first.prompt, second.prompt, third.prompt] as const;
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(prompts[0]).toContain("A request allows 2 member replies.");
          expect(prompts[1]).toContain("add a footer");
          expect(prompts[1]).not.toContain("draft the settings page");
          expect(prompts[1]).not.toContain("A request allows 2 member replies.");
          expect(prompts[2]).toContain("and a header");
          expect(prompts[2]).toContain("draft the settings page");
          expect(prompts[2]).toContain("A request allows 2 member replies.");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  const poolAccount = (
    instanceId: string,
    usedPercent: number,
    driver = ProviderDriverKind.make("claudeAgent"),
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", type: "pro" },
    checkedAt: "2026-12-11T00:00:00.000Z",
    models: [{ slug: "claude-haiku-5-5", name: "Haiku", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-12-11T00:00:00.000Z",
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent,
          windowDurationMins: 300,
        },
      ],
    },
  });

  const poolSettings = (
    primary: ServerProvider,
    others: ReadonlyArray<ServerProvider>,
    strategy: "fillFirst" | "spread" = "fillFirst",
  ) => ({
    projectSettingsOverrides: {
      [ProjectId.make(designBot.projectId)]: {
        defaultModelSelection: {
          instanceId: primary.instanceId,
          model: "claude-haiku-5-5",
        },
        providerInstances: Object.fromEntries(
          [primary, ...others].map((item) => [item.instanceId, { enabled: true }]),
        ),
      },
    },
    openbotAccountPools: { [primary.driver]: { strategy, leftOut: [] } },
  });

  it.effect(
    "automatically fails over from limited pool account A to healthy account B and completes the delivery",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-pool-failover-" });
        const accountA = poolAccount("claudeAgent", 10);
        const accountB = poolAccount("claude-b", 20);
        const threads = fakeThreads();

        const result = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          yield* openChannel();
          const first = yield* Queue.take(threads.startedTurns);
          expect([...threads.turns.values()][0]?.modelSelection?.instanceId).toBe(
            accountA.instanceId,
          );
          threads.lose(first.turnId, "ProviderTurnFailed: HTTP 429 rate_limit exceeded");
          const second = yield* Queue.take(threads.startedTurns);
          expect([...threads.turns.values()][1]?.modelSelection?.instanceId).toBe(
            accountB.instanceId,
          );
          threads.finish(second.turnId, "Completed on account B.");
          const replies = yield* replyLanded;
          const persistedLimits = channels.database.connection
            .prepare("SELECT instance_id, model, reset_at FROM t3_bot_model_limits")
            .all();
          return {
            replies,
            persistedLimits,
            limitedA: channels.limits.isLimited({
              instanceId: accountA.instanceId,
              model: "claude-haiku-5-5",
            }),
            limitedB: channels.limits.isLimited({
              instanceId: accountB.instanceId,
              model: "claude-haiku-5-5",
            }),
          };
        }).pipe(
          Effect.scoped,
          Effect.provide(
            channelsAt(baseDir, poolSettings(accountA, [accountB]), [accountA, accountB]),
          ),
        );

        expect(result.replies.map((entry) => entry.message.text)).toEqual([
          "Usage limit reached. Switched to claude-haiku-5-5 (claude-b).",
          "Completed on account B.",
        ]);
        expect(result.limitedA).toBe(true);
        expect(result.limitedB).toBe(false);
        expect(result.persistedLimits).toEqual([
          expect.objectContaining({
            instance_id: accountA.instanceId,
            model: "claude-haiku-5-5",
          }),
        ]);
        expect(threads.startCalls()).toBe(2);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "holds cleanly without infinite retry when all accounts in the pool are exhausted on non-structured 429",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-pool-exhaust-" });
        const accountA = poolAccount("claudeAgent", 10);
        const accountB = poolAccount("claude-b", 20);
        const threads = fakeThreads();

        const result = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { until, replyLanded } = yield* listen();
          yield* openChannel();
          const first = yield* Queue.take(threads.startedTurns);
          expect([...threads.turns.values()][0]?.modelSelection?.instanceId).toBe(
            accountA.instanceId,
          );
          threads.lose(first.turnId, "HTTP 429 quota exceeded");
          const second = yield* Queue.take(threads.startedTurns);
          expect([...threads.turns.values()][1]?.modelSelection?.instanceId).toBe(
            accountB.instanceId,
          );
          threads.lose(second.turnId, "HTTP 429 usage_limit reached");
          yield* until(
            () =>
              channels.mailbox.unfinished().length === 0 &&
              channels.service.store
                .assignments("channel-1")
                .every((a) => a.state === "interrupted"),
          );
          const bot = channels.bots.profile(designBot.id)!;
          const heldSnapshot = {
            unfinished: channels.mailbox.unfinished(),
            tasks: channels.service.store.tasks("channel-1").map((task) => task.state),
            nextChoice: channels.limits.choose(bot)._tag,
            furtherFailover: channels.limits.failoverForLimit(bot, {
              instanceId: accountB.instanceId,
              model: "claude-haiku-5-5",
            }),
            startsWhileHeld: threads.startCalls(),
          };
          // Once cooldown expires, the held task resumes automatically and completes.
          yield* TestClock.adjust("16 minutes");
          const resumed = yield* Queue.take(threads.startedTurns);
          threads.finish(resumed.turnId, "Completed after cooldown.");
          const replies = yield* replyLanded;
          return { ...heldSnapshot, resumedReplies: replies.map((r) => r.message.text) };
        }).pipe(
          Effect.scoped,
          Effect.provide(
            channelsAt(baseDir, poolSettings(accountA, [accountB]), [accountA, accountB]),
          ),
        );

        expect(result.tasks).toEqual(["queued"]);
        expect(result.unfinished).toEqual([]);
        expect(result.nextChoice).toBe("held");
        expect(result.furtherFailover).toBeNull();
        expect(result.startsWhileHeld).toBe(2);
        expect(result.resumedReplies).toContain("Completed after cooldown.");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "retries on account B when threads.start fails with 429 and stops at pool size when all reject",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-start-429-" });
        const accountA = poolAccount("claudeAgent", 10);
        const accountB = poolAccount("claude-b", 20);
        const threads = fakeThreads();
        const attemptedInstances: string[] = [];
        let rejectB = false;
        const wrappedThreads = {
          ...threads.service,
          start: (input: Parameters<typeof threads.service.start>[0]) => {
            const instanceId = input.modelSelection?.instanceId ?? "";
            attemptedInstances.push(instanceId);
            if (instanceId === accountA.instanceId) {
              return Effect.fail(
                new ChannelThreadError({ reason: "HTTP 429 rate_limit exceeded" }),
              );
            }
            if (rejectB && instanceId === accountB.instanceId) {
              return Effect.fail(new ChannelThreadError({ reason: "HTTP 429 quota exceeded" }));
            }
            return threads.service.start(input);
          },
        };

        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const runner = yield* makeDeliveryRunner(channels, wrappedThreads);
          yield* runner.recover();
          const { replyLanded, taskFailed } = yield* listen();
          yield* openChannel();
          const turn = yield* Queue.take(threads.startedTurns);
          threads.finish(turn.turnId, "Recovered after start 429.");
          const replies = yield* replyLanded;
          expect(replies.map((entry) => entry.message.text)).toEqual([
            "Recovered after start 429.",
          ]);
          expect(attemptedInstances).toEqual([accountA.instanceId, accountB.instanceId]);

          rejectB = true;
          yield* send("send-second", "@Dana try again");
          yield* taskFailed;
          expect(attemptedInstances).toEqual([
            accountA.instanceId,
            accountB.instanceId,
            accountB.instanceId,
          ]);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            channelsAt(baseDir, poolSettings(accountA, [accountB]), [accountA, accountB]),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "tracks incremental contextCharacters accurately across multi-turn deliveries and resets on compaction",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-context-chars-" });
        const threads = fakeThreads();

        yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { until } = yield* listen();
          const settled = (count: number) =>
            until(
              () =>
                channels.service.store
                  .tasks("channel-1")
                  .filter((task) => task.state === "completed").length >= count,
            );
          yield* openChannel();
          const openbotThreadId = channels.service.store.context(
            "channel-1",
            designBot.id,
          ).threadId;
          const first = yield* Queue.take(threads.startedTurns);
          threads.sessions.set(first.threadId, {
            key: `${first.threadId}|provider-thread|0`,
            instanceId: "claudeAgent",
            contextTokens: 40_000,
          });
          const reply1 = "Settings page draft.";
          threads.finish(first.turnId, reply1);
          yield* settled(1);

          const afterTurn1 = channels.limits.contextCharacters(openbotThreadId);
          expect(afterTurn1).toBe(first.prompt.length + reply1.length);

          yield* send("send-footer", "@Dana now add a footer");
          const second = yield* Queue.take(threads.startedTurns);
          const budgetBeforeTurn2 = channels.service.hooks.contextCharacters!(
            designBot.id,
            openbotThreadId,
          );
          expect(budgetBeforeTurn2).toBe(80_000);

          const reply2 = "Footer added cleanly.";
          threads.finish(second.turnId, reply2);
          yield* settled(2);

          const afterTurn2 = channels.limits.contextCharacters(openbotThreadId);
          expect(afterTurn2).toBe(afterTurn1 + second.prompt.length + reply2.length);
          expect(afterTurn2).toBeGreaterThan(afterTurn1);
          // Even after heavy cumulative turn traffic, packet budget stays at the model window cap
          // (matching OpenBot's contextInputCharacters) so long channels never deadlock.
          channels.limits.recordContextCharacters(openbotThreadId, 200_000);
          expect(channels.service.hooks.contextCharacters!(designBot.id, openbotThreadId)).toBe(
            80_000,
          );

          threads.sessions.set(first.threadId, {
            key: `${first.threadId}|provider-thread|1`,
            instanceId: "claudeAgent",
            contextTokens: 40_000,
          });
          yield* send("send-header", "@Dana and a header");
          const third = yield* Queue.take(threads.startedTurns);
          const reply3 = "Header added.";
          threads.finish(third.turnId, reply3);
          yield* settled(3);

          const afterCompaction = channels.limits.contextCharacters(openbotThreadId);
          expect(afterCompaction).toBe(third.prompt.length + reply3.length);
          expect(channels.service.hooks.contextCharacters!(designBot.id, openbotThreadId)).toBe(
            80_000,
          );
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "streams background wake run updates under the active channel turn and syncs the final wake reply",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bg-wake-" });
          const threads = fakeThreads();

          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            yield* openChannel();
            const turn = yield* Deferred.await(threads.started);

            // Initial run emits an interim reply before background work completes.
            yield* Queue.offer(threads.updates, {
              id: "item-1",
              type: "assistant_message",
              threadId: turn.threadId,
              runId: turn.turnId,
              messageId: `${turn.turnId}:interim`,
              text: "Packaging DMG, will sync once done.",
              streaming: false,
              ordinal: 1,
              startedAt: null,
              updatedAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
            } as OrchestrationV2TurnItem);

            // Background task finishes and triggers a wake run with a different runId.
            const wakeRunId = "t3-run-wake-2";
            yield* Queue.offer(threads.updates, {
              id: "item-wake-cmd",
              type: "command_execution",
              threadId: turn.threadId,
              runId: wakeRunId,
              title: "Verify DMG bundle",
              input: "ls -lh release/",
              status: "running",
              ordinal: 2,
              startedAt: DateTime.makeUnsafe("2026-12-10T00:01:00Z"),
              updatedAt: DateTime.makeUnsafe("2026-12-10T00:01:00Z"),
            } as OrchestrationV2TurnItem);
            yield* Queue.offer(threads.updates, {
              id: "item-wake-msg",
              type: "assistant_message",
              threadId: turn.threadId,
              runId: wakeRunId,
              messageId: `${wakeRunId}:reply`,
              text: "DMG build succeeded: release/Bud-Code.dmg",
              streaming: true,
              ordinal: 3,
              startedAt: null,
              updatedAt: DateTime.makeUnsafe("2026-12-10T00:01:05Z"),
            } as OrchestrationV2TurnItem);

            yield* until(() =>
              channels.service.store
                .messages("channel-1")
                .some(
                  (entry) => entry.message.text === "DMG build succeeded: release/Bud-Code.dmg",
                ),
            );
            expect(channels.turns.channelSteps("channel-1")).toEqual([
              expect.objectContaining({ label: "Verify DMG bundle", status: "running" }),
            ]);

            threads.finishWithMessages(turn.turnId, [
              {
                id: `${turn.turnId}:interim`,
                turnId: turn.turnId,
                text: "Packaging DMG, will sync once done.",
                createdAt: "2026-12-10T00:00:00.000Z",
                streaming: false,
              },
              {
                id: `${wakeRunId}:reply`,
                turnId: turn.turnId,
                text: "DMG build succeeded: release/Bud-Code.dmg",
                createdAt: "2026-12-10T00:01:05.000Z",
                streaming: false,
              },
            ]);
            yield* until(() =>
              channels.service.store.tasks("channel-1").every((task) => task.state === "completed"),
            );

            const agentReplies = channels.service.store
              .messages("channel-1")
              .filter((entry) => entry.author.kind === "agent")
              .map((entry) => entry.message.text);
            expect(agentReplies).toEqual([
              "Packaging DMG, will sync once done.",
              "DMG build succeeded: release/Bud-Code.dmg",
            ]);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "syncs a late background wake reply into the channel when it completes after delivery settlement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-late-wake-" });
          const threads = fakeThreads();

          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            yield* openChannel();
            const turn = yield* Deferred.await(threads.started);
            threads.finish(turn.turnId, "Started background job.");
            yield* until(() =>
              channels.service.store.tasks("channel-1").every((task) => task.state === "completed"),
            );

            // Simulate a late wake run finishing on the channel work thread after settlement.
            const lateRunId = "t3-run-late-wake";
            threads.replies.set(lateRunId, [
              {
                id: `${lateRunId}:reply`,
                turnId: lateRunId,
                text: "Late wake result: all checks passed.",
                createdAt: "2026-12-10T00:10:00.000Z",
                streaming: false,
              },
            ]);
            yield* Queue.offer(threads.finishedRuns, {
              id: lateRunId,
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
            });

            yield* until(() =>
              channels.service.store
                .messages("channel-1")
                .some((entry) => entry.message.text === "Late wake result: all checks passed."),
            );

            // Offering the same completed run again must not duplicate the message.
            yield* Queue.offer(threads.finishedRuns, {
              id: lateRunId,
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
            });
            yield* TestClock.adjust("50 millis");
            const agentReplies = channels.service.store
              .messages("channel-1")
              .filter((entry) => entry.author.kind === "agent")
              .map((entry) => entry.message.text);
            expect(agentReplies).toEqual([
              "Started background job.",
              "Late wake result: all checks passed.",
            ]);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "empty-reply retry starts a fresh run key and stops after one retry without hot-looping",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-empty-retry-" });
          const threads = fakeThreads();

          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            yield* openChannel();
            const first = yield* Queue.take(threads.startedTurns);
            // Complete the first turn with zero messages (empty reply before any tool action).
            threads.finishWithMessages(first.turnId, []);

            // Must start a NEW run (fresh key, distinct turnId), not replay `first.turnId`.
            const second = yield* Queue.take(threads.startedTurns);
            expect(second.turnId).not.toBe(first.turnId);
            // Even if the retry ALSO finishes empty, it must settle without looping forever.
            threads.finishWithMessages(second.turnId, []);
            yield* until(
              () =>
                channels.mailbox.unfinished().length === 0 &&
                channels.mailbox.queued().length === 0 &&
                channels.service.store.tasks("channel-1").every((t) => t.state === "completed"),
            );
            expect(threads.startCalls()).toBe(2);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "releasing a channel lane emits queue-changed so another channel parked on busy wakes and completes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-busy-wake-" });
          const threads = fakeThreads();

          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until: untilB } = yield* listen("channel-2");
            // Limit bot concurrency to 1 so channel-2 parks on `hooks.busy() === true`.
            channels.bots.upsert({ ...designBot, taskLimit: 1 });
            yield* channels.service.command(
              {
                type: "save",
                operationId: "save-ch1",
                channelId: "channel-1",
                draft: {
                  name: "channel-1",
                  title: "channel-1",
                  instructions: "",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              actor,
            );
            yield* channels.service.command(
              {
                type: "save",
                operationId: "save-ch2",
                channelId: "channel-2",
                draft: {
                  name: "channel-2",
                  title: "channel-2",
                  instructions: "",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              actor,
            );
            yield* channels.service.command(
              {
                type: "send",
                operationId: "send-ch1",
                channelId: "channel-1",
                text: "@Dana work on channel 1",
                recipientAgentId: null,
                replyToMessageId: null,
                attachmentDraftIds: [],
              },
              actor,
            );
            const first = yield* Queue.take(threads.startedTurns);

            // Send to channel-2 while Dana's single lane is occupied by channel-1.
            yield* channels.service.command(
              {
                type: "send",
                operationId: "send-ch2",
                channelId: "channel-2",
                text: "@Dana work on channel 2",
                recipientAgentId: null,
                replyToMessageId: null,
                attachmentDraftIds: [],
              },
              actor,
            );
            yield* TestClock.adjust("50 millis");
            expect(yield* Queue.size(threads.startedTurns)).toBe(0);

            // Finishing channel-1 releases its lane and must wake channel-2 via queue-changed.
            threads.finish(first.turnId, "Done in channel 1.");
            const second = yield* Queue.take(threads.startedTurns);
            threads.finish(second.turnId, "Done in channel 2.");
            yield* untilB(() =>
              channels.service.store
                .messages("channel-2")
                .some((entry) => entry.message.text === "Done in channel 2."),
            );
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "replaces progress entry in place when an assistant message flips from streaming to commentary",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-phase-flip-" });
          const threads = fakeThreads();

          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            yield* openChannel();
            const turn = yield* Deferred.await(threads.started);
            const openbotThreadId = channels.service.store.context(
              "channel-1",
              designBot.id,
            ).threadId;

            yield* Queue.offer(threads.updates, {
              id: "item-1",
              type: "assistant_message",
              threadId: turn.threadId,
              runId: turn.turnId,
              messageId: "msg-flip-1",
              text: "Checking the logs...",
              streaming: true,
              ordinal: 1,
              startedAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
              updatedAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
            } as OrchestrationV2TurnItem);
            yield* until(
              () => channels.service.hooks.loadedSnapshot?.(openbotThreadId)?.messages.length === 1,
            );

            // Same messageId transitions to phase: "commentary" (id changes to `${baseId}:narration:0`).
            yield* Queue.offer(threads.updates, {
              id: "item-1",
              type: "assistant_message",
              threadId: turn.threadId,
              runId: turn.turnId,
              messageId: "msg-flip-1",
              phase: "commentary",
              text: "Checking the logs...",
              streaming: false,
              ordinal: 1,
              startedAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
              updatedAt: DateTime.makeUnsafe("2026-12-10T00:00:01Z"),
            } as OrchestrationV2TurnItem);
            yield* until(
              () =>
                channels.service.hooks
                  .loadedSnapshot?.(openbotThreadId)
                  ?.messages.some((m) => m.itemType === "commentary") === true,
            );
            const snapshot = channels.service.hooks.loadedSnapshot?.(openbotThreadId);
            expect(snapshot?.messages).toHaveLength(1);
            expect(snapshot?.messages[0]?.id).toBe("msg-flip-1:narration:0");

            threads.finish(turn.turnId, "Done.");
            yield* until(() =>
              channels.service.store.tasks("channel-1").every((t) => t.state === "completed"),
            );
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "syncLateChannelRun ignores idle-compact runs, NO_UPDATE replies, archived channels, and paused tasks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-late-guard-" });
          const threads = fakeThreads();

          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            yield* openChannel();
            const turn = yield* Deferred.await(threads.started);
            threads.finish(turn.turnId, "Initial reply.");
            yield* until(() =>
              channels.service.store.tasks("channel-1").every((task) => task.state === "completed"),
            );

            // 1. idle-compact run must be ignored.
            threads.replies.set("run-compact", [
              {
                id: "run-compact:reply",
                turnId: "run-compact",
                text: "Compacted conversation.",
                createdAt: "2026-12-10T00:05:00.000Z",
                streaming: false,
              },
            ]);
            yield* Queue.offer(threads.finishedRuns, {
              id: "run-compact",
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
              userMessageId: `idle-compact:${turn.threadId}:${turn.turnId}`,
            });

            // 2. [[no-update]] late wake must be ignored.
            threads.replies.set("run-noupdate", [
              {
                id: "run-noupdate:reply",
                turnId: "run-noupdate",
                text: "[[no-update]]",
                createdAt: "2026-12-10T00:06:00.000Z",
                streaming: false,
              },
            ]);
            yield* Queue.offer(threads.finishedRuns, {
              id: "run-noupdate",
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
            });

            // 3. Paused task must block late sync.
            const task = channels.service.store.tasks("channel-1")[0]!;
            channels.service.store.update(channels.service.store.get("channel-1"), {
              tasks: [{ ...task, state: "paused", revision: task.revision + 1 }],
            });
            threads.replies.set("run-while-paused", [
              {
                id: "run-while-paused:reply",
                turnId: "run-while-paused",
                text: "Should not appear while paused.",
                createdAt: "2026-12-10T00:07:00.000Z",
                streaming: false,
              },
            ]);
            yield* Queue.offer(threads.finishedRuns, {
              id: "run-while-paused",
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
            });

            // 4. Archived channel must block late sync even if task is completed.
            channels.service.store.update(
              { ...channels.service.store.get("channel-1"), archived: true },
              { tasks: [{ ...task, state: "completed", revision: task.revision + 2 }] },
            );
            threads.replies.set("run-while-archived", [
              {
                id: "run-while-archived:reply",
                turnId: "run-while-archived",
                text: "Should not appear while archived.",
                createdAt: "2026-12-10T00:08:00.000Z",
                streaming: false,
              },
            ]);
            yield* Queue.offer(threads.finishedRuns, {
              id: "run-while-archived",
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
            });

            yield* TestClock.adjust("50 millis");
            const agentReplies = channels.service.store
              .messages("channel-1")
              .filter((entry) => entry.author.kind === "agent")
              .map((entry) => entry.message.text);
            expect(agentReplies).toEqual(["Initial reply."]);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "injects host admin turnPromptBlock into channel prompts and interrupts turns exceeding maxTurnsPerRun",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-max-turns-" });
          const threads = fakeThreads();
          const interrupted = yield* Queue.unbounded<string>();
          const spyThreads = {
            ...threads.service,
            interrupt: (turn: Parameters<typeof threads.service.interrupt>[0]) =>
              Queue.offer(interrupted, turn.turnId).pipe(
                Effect.andThen(threads.service.interrupt(turn)),
              ),
          };

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            yield* makeDeliveryRunner(channels, spyThreads);
            channels.bots.upsert(designBot);
            yield* channels.adminPolicies.updatePolicies({
              sharedPersonality: "Direct and calm.",
              maxTurnsPerRun: 1,
            });
            yield* channels.service.command(
              {
                type: "save",
                operationId: "save-max-turns",
                channelId: "channel-1",
                draft: {
                  name: "channel-1",
                  title: "channel-1",
                  instructions: "",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              actor,
            );
            yield* channels.service.command(
              {
                type: "send",
                operationId: "send-max-turns",
                channelId: "channel-1",
                text: "@Dana run tools",
                recipientAgentId: null,
                replyToMessageId: null,
                attachmentDraftIds: [],
              },
              actor,
            );
            const turn = yield* Queue.take(threads.startedTurns);
            expect(turn.prompt).toContain("<openbot_host_policies>");
            expect(turn.prompt).toContain("Direct and calm.");

            // Emit 2 distinct tool steps to exceed maxTurnsPerRun = 1.
            yield* Queue.offer(threads.updates, {
              type: "dynamic_tool",
              id: "tool-1",
              threadId: turn.threadId,
              runId: turn.turnId,
              toolName: "read_file",
              status: "completed",
            } as unknown as OrchestrationV2TurnItem);
            yield* Queue.offer(threads.updates, {
              type: "dynamic_tool",
              id: "tool-2",
              threadId: turn.threadId,
              runId: turn.turnId,
              toolName: "write_file",
              status: "running",
            } as unknown as OrchestrationV2TurnItem);

            const interruptedTurnId = yield* Queue.take(interrupted);
            expect(interruptedTurnId).toBe(turn.turnId);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "commits staged bot memories on completed channel and DM/routine turns and discards them on failed turns",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mem-commit-" });
          const threads = fakeThreads();
          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            yield* openChannel();

            // 1. Non-isolated channel turn commits staged remember on completion.
            const channelTurn = yield* Queue.take(threads.startedTurns);
            const staged1 = channels.botMemories.actions.handleTool(
              {
                threadId: channelTurn.threadId,
                turnId: channelTurn.turnId,
                callId: "call-mem-1",
                namespace: null,
                tool: "remember",
                arguments: {
                  text: "User prefers concise TypeScript examples.",
                  inclusion: "essential",
                },
              },
              designBot.id,
            );
            expect(staged1?.success).toBe(true);
            threads.finish(channelTurn.turnId, "Saved your preference.");
            yield* until(() =>
              channels.service.store.tasks("channel-1").every((t) => t.state === "completed"),
            );
            expect(channels.botMemories.list(designBot.id).map((m) => m.text)).toContain(
              "User prefers concise TypeScript examples.",
            );

            // 2. Direct/routine delivery commits staged remember on completion.
            const dmReceipt = yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "Remember our deploy window",
            });
            channels.service.hooks.schedule(designBot.id);
            expect(dmReceipt.deliveries).toHaveLength(1);
            const dmTurn = yield* Queue.take(threads.startedTurns);
            channels.botMemories.actions.handleTool(
              {
                threadId: dmTurn.threadId,
                turnId: dmTurn.turnId,
                callId: "call-mem-2",
                namespace: null,
                tool: "remember",
                arguments: {
                  text: "Deploy window is Tuesday 10:00 UTC.",
                  inclusion: "searchable",
                },
              },
              designBot.id,
            );
            threads.finish(dmTurn.turnId, "Noted.");
            yield* until(() =>
              channels.botMemories
                .list(designBot.id)
                .some((m) => m.text === "Deploy window is Tuesday 10:00 UTC."),
            );

            // 3. Failed delivery discards staged remember instead of committing or leaking it.
            const failedReceipt = yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "This turn fails",
            });
            channels.service.hooks.schedule(designBot.id);
            const failedDeliveryId = failedReceipt.deliveries[0]!.id;
            const failedTurn = yield* Queue.take(threads.startedTurns);
            channels.botMemories.actions.handleTool(
              {
                threadId: failedTurn.threadId,
                turnId: failedTurn.turnId,
                callId: "call-mem-3",
                namespace: null,
                tool: "remember",
                arguments: {
                  text: "Should never persist from failed turn.",
                  inclusion: "searchable",
                },
              },
              designBot.id,
            );
            const failedDone = yield* Deferred.make<void>();
            const stopWatchingMailbox = channels.mailbox.onChange(() => {
              if (channels.mailbox.getDelivery(failedDeliveryId)?.delivery.status === "failed") {
                Deferred.doneUnsafe(failedDone, Effect.void);
              }
            });
            try {
              threads.lose(failedTurn.turnId, "provider crashed");
              yield* Deferred.await(failedDone);
            } finally {
              stopWatchingMailbox();
            }
            expect(channels.botMemories.list(designBot.id).map((m) => m.text)).not.toContain(
              "Should never persist from failed turn.",
            );
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "isolates external messaging replies per inbound delivery and never leaks local or routine turns externally",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-route-" });
          const threads = fakeThreads();
          const sentTelegramMessages: Array<{ readonly chatId: string; readonly text: string }> =
            [];
          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);
            const mockFetch: typeof fetch = (async (input, init) => {
              const url = String(input);
              if (url.includes("/getMe")) {
                return new Response(JSON.stringify({ ok: true, result: { username: "tg_test" } }), {
                  status: 200,
                });
              }
              if (url.includes("/sendMessage") || url.includes("/editMessageText")) {
                const body = JSON.parse(String(init?.body ?? "{}")) as {
                  chat_id?: string;
                  text?: string;
                };
                sentTelegramMessages.push({
                  chatId: String(body.chat_id ?? ""),
                  text: String(body.text ?? ""),
                });
                return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
                  status: 200,
                });
              }
              return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }) as typeof fetch;

            const messaging = yield* makeBotMessaging(baseDir, {
              changed: () => {},
              httpFetch: mockFetch,
              onInboundMessage: (msg) =>
                Effect.gen(function* () {
                  if (msg.botId && channels.bots.get(msg.botId)) {
                    yield* channels.mailbox.enqueue({
                      sender: { kind: "user" },
                      recipientAgentIds: [msg.botId],
                      text: `[${msg.platform}:${msg.senderName}] ${msg.text}`,
                      draftIds: [],
                      replyToMessageId: null,
                    });
                    channels.service.hooks.schedule(msg.botId);
                  }
                }).pipe(Effect.ignore),
            });
            const runnerChannels = { ...channels, messaging };
            yield* makeDeliveryRunner(runnerChannels, threads.service);

            yield* messaging.action({
              _tag: "connect",
              platform: "telegram",
              name: "TG Bot",
              token: "123:test",
              signingSecret: "tg-secret",
              botId: designBot.id,
            });
            const connId = messaging.snapshot().connections[0]!.id;

            // Two external users message the same bot back-to-back before the first finishes.
            const alicePayload = new TextEncoder().encode(
              JSON.stringify({
                message: {
                  message_id: 1,
                  chat: { id: 1001 },
                  from: { id: 11, username: "alice" },
                  text: "hello from alice",
                },
              }),
            );
            const bobPayload = new TextEncoder().encode(
              JSON.stringify({
                message: {
                  message_id: 2,
                  chat: { id: 2002 },
                  from: { id: 22, username: "bob" },
                  text: "hello from bob",
                },
              }),
            );
            expect(
              (yield* messaging.receiveTelegramWebhook(connId, alicePayload, "tg-secret")).status,
            ).toBe(200);
            expect(
              (yield* messaging.receiveTelegramWebhook(connId, bobPayload, "tg-secret")).status,
            ).toBe(200);

            const aliceTurn = yield* Queue.take(threads.startedTurns);
            expect(aliceTurn.prompt).toContain("hello from alice");
            threads.finish(aliceTurn.turnId, "Reply for Alice");

            const bobTurn = yield* Queue.take(threads.startedTurns);
            expect(bobTurn.prompt).toContain("hello from bob");
            threads.finish(bobTurn.turnId, "Reply for Bob");
            yield* TestClock.adjust("50 millis");

            // Local DM, local routine, and local channel turns must NEVER forward externally.
            yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "Local UI message",
            });
            channels.service.hooks.schedule(designBot.id);
            const localDmTurn = yield* Queue.take(threads.startedTurns);
            threads.finish(localDmTurn.turnId, "Private local DM reply");

            yield* channels.mailbox.enqueue({
              sender: {
                kind: "routine",
                routineId: "rt-1",
                routineName: "Daily check",
                runId: "run-rt-1",
                scheduledFor: "2026-12-10T00:00:00.000Z",
              },
              recipientAgentIds: [designBot.id],
              text: "Run routine",
            });
            channels.service.hooks.schedule(designBot.id);
            const routineTurn = yield* Queue.take(threads.startedTurns);
            threads.finish(routineTurn.turnId, "Private routine output");

            yield* channels.service.command(
              {
                type: "save",
                operationId: "save-local-ch",
                channelId: "channel-1",
                draft: {
                  name: "channel-1",
                  title: "channel-1",
                  instructions: "",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              actor,
            );
            yield* channels.service.command(
              {
                type: "send",
                operationId: "send-local-ch",
                channelId: "channel-1",
                text: "@Dana local channel prompt",
                recipientAgentId: null,
                replyToMessageId: null,
                attachmentDraftIds: [],
              },
              actor,
            );
            const localChTurn = yield* Queue.take(threads.startedTurns);
            threads.finish(localChTurn.turnId, "Private local channel reply");
            yield* TestClock.adjust("50 millis");

            expect(sentTelegramMessages).toEqual([
              { chatId: "1001", text: "Dana is working…" },
              { chatId: "1001", text: "Reply for Alice" },
              { chatId: "2002", text: "Dana is working…" },
              { chatId: "2002", text: "Reply for Bob" },
            ]);
          }).pipe(
            Effect.scoped,
            Effect.provide(
              Layer.mergeAll(
                channelsAt(baseDir),
                ServerSecretStore.layer.pipe(
                  Layer.provideMerge(
                    ServerConfig.layerTest(baseDir, baseDir).pipe(
                      Layer.provideMerge(
                        Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "allows a bot to send a self-note to its own main chat without reply loops and rejects mixed self+other recipients",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-self-note-" });
          const threads = fakeThreads();
          const secondBot = {
            ...designBot,
            id: "bot-code",
            name: "Cody",
            projectId: ProjectId.make("openbot:code"),
          };
          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            channels.bots.upsert(designBot);
            channels.bots.upsert(secondBot);

            const receipt = yield* channels.sendMessage(designBot.id, "openbot:channel-thread", {
              recipientAgentIds: [designBot.id],
              text: "Follow up on release notes in main chat.",
            });
            expect(receipt.deliveries).toHaveLength(1);
            const stored = channels.mailbox.getDelivery(receipt.deliveries[0]!.id);
            expect(stored?.senderTaskId).toBeUndefined();
            expect(stored?.delivery.expectsReply).toBe(false);

            const turn = yield* Queue.take(threads.startedTurns);
            expect(turn.prompt).toBe("Follow up on release notes in main chat.");
            threads.finish(turn.turnId, "Got it.");
            yield* TestClock.adjust("50 millis");
            // Self-note must not enqueue an automatic teammate reply back to itself.
            expect(channels.mailbox.queued()).toHaveLength(0);

            const mixed = yield* Effect.result(
              channels.sendMessage(designBot.id, "openbot:channel-thread", {
                recipientAgentIds: [designBot.id, secondBot.id],
                text: "Mixed recipients should fail",
              }),
            );
            expect(mixed._tag).toBe("Failure");
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "syncLateChannelRun rolls back snapshot and skips external forwarding when ChannelService rejects the late event",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-late-reject-" });
          const threads = fakeThreads();
          const forwarded: Array<string> = [];
          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const origEvent = channels.service.event.bind(channels.service);
            let dropNextLateEvents = false;
            channels.service.event = ((event) => {
              if (dropNextLateEvents) return;
              origEvent(event);
            }) as typeof channels.service.event;
            const spyChannels = {
              ...channels,
              messaging: {
                ...channels.messaging,
                forwardReplyToExternal: (key: string, text: string) =>
                  Effect.sync(() => {
                    forwarded.push(`${key}:${text}`);
                    return {
                      posted: true as const,
                      connectionId: "conn-1",
                      platform: "slack" as const,
                      chatId: "C1",
                    };
                  }),
              },
            };
            yield* makeDeliveryRunner(spyChannels, threads.service);
            channels.bots.upsert(designBot);
            yield* channels.service.command(
              {
                type: "save",
                operationId: "save-late-reject",
                channelId: "channel-1",
                draft: {
                  name: "channel-1",
                  title: "channel-1",
                  instructions: "",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              actor,
            );
            yield* channels.service.command(
              {
                type: "send",
                operationId: "send-late-reject",
                channelId: "channel-1",
                text: "@Dana kick off job",
                recipientAgentId: null,
                replyToMessageId: null,
                attachmentDraftIds: [],
              },
              { id: "external:slack:alice", name: "alice" },
            );
            const turn = yield* Queue.take(threads.startedTurns);
            threads.finish(turn.turnId, "Initial reply.");
            yield* TestClock.adjust("50 millis");

            const reqMsg = channels.service.store
              .messages("channel-1")
              .find((entry) => entry.author.id === "external:slack:alice");
            expect(reqMsg).toBeDefined();
            yield* channels.messaging.recordInboundRoute(
              `channel-msg:channel-1:${reqMsg!.message.id}`,
              {
                connectionId: "conn-1",
                platform: "slack",
                chatId: "C1",
                threadTs: "1.1",
                replyToMessageId: "1.1",
                senderId: "U1",
              },
            );

            const ctx = channels.service.store.context("channel-1", designBot.id);
            const snapshotBefore = channels.database.threads.readConversation(
              designBot.id,
              ctx.threadId,
            );

            // Simulate ChannelService rejecting/ignoring the late wake events without persisting a channel message.
            dropNextLateEvents = true;
            threads.replies.set("run-late-rejected", [
              {
                id: "m-late-rejected",
                turnId: "run-late-rejected",
                text: "Rejected late reply.",
                createdAt: "2026-12-10T00:05:00.000Z",
                streaming: false,
              },
            ]);
            yield* Queue.offer(threads.finishedRuns, {
              id: "run-late-rejected",
              status: "completed",
              threadId: ThreadId.make(turn.threadId),
            });
            yield* TestClock.adjust("50 millis");

            const snapshotAfter = channels.database.threads.readConversation(
              designBot.id,
              ctx.threadId,
            );
            expect(snapshotAfter.messages.map((m) => m.id)).toEqual(
              snapshotBefore.messages.map((m) => m.id),
            );
            expect(forwarded).toEqual([]);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "suppresses routine_no_update answers with accompanying text and immediately forwards normal routine completions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-routine-quiet-",
          });
          const threads = fakeThreads();
          const routineCalls: Array<{
            readonly runId: string;
            readonly answer: string | null;
            readonly quiet?: boolean;
            readonly status?: string;
          }> = [];
          const recordedAnswers: Array<{ readonly turnId: string; readonly answer: string }> = [];

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const origRecord = channels.recordDeliveryAnswer.bind(channels);
            const spyChannels = {
              ...channels,
              recordDeliveryAnswer: (input: {
                readonly agentId: string;
                readonly deliveryId: string;
                readonly turnId: string;
                readonly text: string | null;
                readonly status: string;
              }) => {
                if (input.text !== null) {
                  recordedAnswers.push({ turnId: input.turnId, answer: input.text });
                }
                origRecord(input);
              },
              routineResults: {
                ...channels.routineResults,
                onRoutineFinished: (run: {
                  readonly runId: string;
                  readonly answer: string | null;
                  readonly quiet?: boolean;
                  readonly status?: string;
                }) =>
                  Effect.sync(() => {
                    routineCalls.push({
                      runId: run.runId,
                      answer: run.answer,
                      ...(run.quiet !== undefined ? { quiet: run.quiet } : {}),
                      ...(run.status !== undefined ? { status: run.status } : {}),
                    });
                    return null;
                  }),
              },
            };
            yield* makeDeliveryRunner(spyChannels, threads.service);
            channels.bots.upsert(designBot);

            // 1. Quiet routine (routine_no_update called) that still outputs text must NOT leak.
            yield* channels.mailbox.enqueue({
              sender: {
                kind: "routine",
                routineId: "rt-quiet",
                routineName: "Quiet Watch",
                runId: "run-quiet-1",
                scheduledFor: "2026-12-10T00:00:00.000Z",
              },
              recipientAgentIds: [designBot.id],
              text: "Check status silently",
            });
            channels.service.hooks.schedule(designBot.id);
            const quietTurn = yield* Queue.take(threads.startedTurns);
            channels.turns.recordOutcome(quietTurn.turnId, true);
            threads.finish(quietTurn.turnId, "Nothing changed, internal note only.");
            yield* TestClock.adjust("50 millis");

            expect(recordedAnswers).toEqual([]);
            expect(routineCalls).toEqual([
              {
                runId: "run-quiet-1",
                answer: null,
                quiet: true,
                status: "completed",
              },
            ]);

            // 2. Normal completed routine immediately records answer and notifies routineResults.
            yield* channels.mailbox.enqueue({
              sender: {
                kind: "routine",
                routineId: "rt-normal",
                routineName: "Daily Summary",
                runId: "run-normal-1",
                scheduledFor: "2026-12-10T01:00:00.000Z",
              },
              recipientAgentIds: [designBot.id],
              text: "Produce summary",
            });
            channels.service.hooks.schedule(designBot.id);
            const normalTurn = yield* Queue.take(threads.startedTurns);
            threads.finish(normalTurn.turnId, "All builds green.");
            yield* TestClock.adjust("50 millis");

            expect(recordedAnswers).toEqual([
              { turnId: normalTurn.turnId, answer: "All builds green." },
            ]);
            expect(routineCalls[1]).toEqual({
              runId: "run-normal-1",
              answer: "All builds green.",
              quiet: false,
              status: "completed",
            });
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "sends working, completed, and failed status updates for externally-bound deliveries without breaking turns on status errors",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-ext-status-",
          });
          const threads = fakeThreads();
          const statusLog: Array<{ readonly key: string; readonly type: string }> = [];
          const forwarded: Array<string> = [];

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const spyChannels = {
              ...channels,
              messaging: {
                ...channels.messaging,
                sendStatusUpdate: (
                  target:
                    | string
                    | {
                        readonly connectionId: string;
                        readonly chatId: string;
                        readonly threadTs?: string | null;
                        readonly replyToMessageId?: string | null;
                      },
                  status: { readonly type: string },
                ) => {
                  statusLog.push({
                    key:
                      typeof target === "string"
                        ? target
                        : `${target.connectionId}:${target.chatId}`,
                    type: status.type,
                  });
                  return Effect.succeed({ ok: false });
                },
                forwardReplyToExternal: (key: string, text: string) =>
                  Effect.sync(() => {
                    forwarded.push(`${key}:${text}`);
                    return {
                      posted: true as const,
                      connectionId: "conn-tg",
                      platform: "telegram" as const,
                      chatId: "1001",
                    };
                  }),
              },
            };
            yield* makeDeliveryRunner(spyChannels, threads.service);
            channels.bots.upsert(designBot);

            // Bind an external route directly to the first DM delivery (completes).
            const okReceipt = yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "[telegram:alice] ping",
            });
            const okDel = okReceipt.deliveries[0]!;
            yield* channels.messaging.recordInboundRoute(`delivery:${okDel.id}`, {
              connectionId: "conn-tg",
              platform: "telegram",
              chatId: "1001",
              threadTs: null,
              replyToMessageId: "1",
              senderId: "11",
            });
            channels.service.hooks.schedule(designBot.id);
            const okTurn = yield* Queue.take(threads.startedTurns);
            threads.finish(okTurn.turnId, "pong");
            yield* TestClock.adjust("50 millis");

            // Bind an external route to a second DM delivery that fails.
            const failReceipt = yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "[telegram:alice] fail",
            });
            const failDel = failReceipt.deliveries[0]!;
            yield* channels.messaging.recordInboundRoute(`delivery:${failDel.id}`, {
              connectionId: "conn-tg",
              platform: "telegram",
              chatId: "1001",
              threadTs: null,
              replyToMessageId: "2",
              senderId: "11",
            });
            channels.service.hooks.schedule(designBot.id);
            const failTurn = yield* Queue.take(threads.startedTurns);
            threads.finishWithMessages(failTurn.turnId, [], "failed");
            yield* TestClock.adjust("50 millis");

            expect(statusLog).toEqual([
              { key: `delivery:${okDel.id}`, type: "working" },
              { key: `delivery:${okDel.id}`, type: "completed" },
              { key: `delivery:${failDel.id}`, type: "working" },
              { key: `delivery:${failDel.id}`, type: "failed" },
            ]);
            expect(forwarded).toEqual([`delivery:${okDel.id}:pong`]);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists active BotUsageLimits backup state in SQLite across restarts and restores primary after reset",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-usage-backup-db-",
          });
          const backup = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.5",
          };

          yield* Effect.gen(function* () {
            const { bots, limits } = yield* OpenBotChannels;
            bots.upsert({
              ...designBot,
              backupModels: { automatic: false, order: [backup] },
            });
            const profile = bots.profile(designBot.id)!;
            limits.limit(profile.modelSelection!, 60_000);
            limits.activateBackup(profile, backup, 60_000);
            expect(limits.activeBackup(designBot.id)?.selection).toEqual(backup);
            expect(limits.choose(profile)).toMatchObject({ _tag: "backup", selection: backup });
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          // Fresh restart on the same SQLite DB restores the active backup until reset passes.
          yield* Effect.gen(function* () {
            const { bots, limits } = yield* OpenBotChannels;
            const profile = bots.profile(designBot.id)!;
            expect(limits.activeBackup(designBot.id)?.selection).toEqual(backup);
            expect(limits.choose(profile)).toMatchObject({ _tag: "backup", selection: backup });

            yield* TestClock.adjust("61 seconds");
            expect(limits.choose(profile)).toMatchObject({ _tag: "own" });
            expect(limits.activeBackup(designBot.id)).toBeNull();
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "prompts with an AskUi card for manual backup switching and retries on switch or holds on cancel",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-manual-backup-",
          });
          const threads = fakeThreads();
          const backup = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.5",
          };

          const replies = yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { replyLanded, until } = yield* listen();
            yield* openChannel();
            channels.bots.upsert({
              ...designBot,
              backupModels: { automatic: false, order: [backup] },
            });

            const first = yield* Queue.take(threads.startedTurns);
            threads.limit(first.turnId, "1970-01-01T00:05:00.000Z");

            // Wait for the blocking AskUi confirmation card.
            yield* until(() => channels.askUi.snapshot().pendingRequests.length === 1);
            const pending = channels.askUi.snapshot().pendingRequests[0]!;
            expect(pending.title).toBe("Usage limit reached");
            expect(pending.actions?.map((action) => action.id)).toEqual(["switch", "cancel"]);

            yield* channels.askUi.action({
              _tag: "respond",
              requestId: pending.requestId,
              actionId: "switch",
            });

            const retry = yield* Queue.take(threads.startedTurns);
            expect([...threads.turns.values()].at(-1)?.modelSelection).toEqual(backup);
            threads.finish(retry.turnId, "Completed after manual switch.");
            return yield* replyLanded;
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(replies.map((entry) => entry.message.text)).toContain(
            "Completed after manual switch.",
          );

          // Cancel path: declining the card does not switch to the backup model.
          const cancelDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-manual-cancel-",
          });
          const cancelThreads = fakeThreads();
          yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(cancelThreads);
            const { until } = yield* listen();
            yield* openChannel();
            channels.bots.upsert({
              ...designBot,
              backupModels: { automatic: false, order: [backup] },
            });

            const first = yield* Queue.take(cancelThreads.startedTurns);
            cancelThreads.limit(first.turnId, "1970-01-01T00:05:00.000Z");
            yield* until(() => channels.askUi.snapshot().pendingRequests.length === 1);
            const pending = channels.askUi.snapshot().pendingRequests[0]!;
            yield* channels.askUi.action({
              _tag: "respond",
              requestId: pending.requestId,
              actionId: "cancel",
            });
            yield* until(() =>
              channels.service.store
                .assignments("channel-1")
                .some((assignment) => assignment.state === "interrupted"),
            );
            expect(cancelThreads.startCalls()).toBe(1);
            expect(channels.limits.activeBackup(designBot.id)).toBeNull();
          }).pipe(Effect.scoped, Effect.provide(channelsAt(cancelDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "automatically fails over to a backup model when an early transient provider error occurs before any answer",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-early-failover-",
          });
          const threads = fakeThreads();
          const backup = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.5",
          };

          const replies = yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { replyLanded } = yield* listen();
            yield* openChannel();
            channels.bots.upsert({
              ...designBot,
              backupModels: { automatic: true, order: [backup] },
            });

            const first = yield* Queue.take(threads.startedTurns);
            threads.lose(first.turnId, "503 Service Unavailable: upstream overloaded");

            const retry = yield* Queue.take(threads.startedTurns);
            expect([...threads.turns.values()].at(-1)?.modelSelection).toEqual(backup);
            threads.finish(retry.turnId, "Recovered on backup after 503.");
            return yield* replyLanded;
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(replies.map((entry) => entry.message.text)).toEqual([
            "Recovered on backup after 503.",
          ]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "runs Agent Tasks end-to-end (start -> running -> completed), branches from DM with history injection, and sets terminal mailbox status before notifying wait_for_task listeners",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-agent-tasks-e2e-",
          });
          const threads = fakeThreads();
          const dmThreadId = ThreadId.make("dm-source-thread");
          const serviceWithChat: typeof threads.service = {
            ...threads.service,
            chatMessages: (projectId, threadId) =>
              Effect.succeed(
                projectId === designBot.projectId && threadId === dmThreadId
                  ? {
                      title: "Main Chat",
                      messages: [
                        {
                          id: MessageId.make("dm-m1"),
                          author: "user" as const,
                          text: "Earlier DM context: target Q4 launch",
                          createdAt: "2026-12-10T00:00:00.000Z",
                          completed: true,
                        },
                        {
                          id: MessageId.make("dm-m2"),
                          author: "assistant" as const,
                          text: "Understood, Q4 launch is the priority.",
                          createdAt: "2026-12-10T00:01:00.000Z",
                          completed: true,
                        },
                      ],
                    }
                  : null,
              ),
          };

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);
            yield* makeDeliveryRunner(channels, serviceWithChat);

            // 1. Track mailbox status at the exact instant agentTask / MCP completion fires.
            const observedMailboxStatusOnEvent: string[] = [];
            let trackedDeliveryId = "";
            const firstDone = yield* Deferred.make<void>();
            const branchDone = yield* Deferred.make<void>();
            let firstTaskId = "";
            let branchTaskId = "";
            const unsub = channels.agentTasks.onEvent((event) => {
              if (event.task.state === "idle") {
                if (event.task.id === firstTaskId && trackedDeliveryId) {
                  const status =
                    channels.mailbox.getDelivery(trackedDeliveryId)?.delivery.status ?? "missing";
                  observedMailboxStatusOnEvent.push(status);
                  Deferred.doneUnsafe(firstDone, Exit.succeed(undefined));
                }
                if (event.task.id === branchTaskId) {
                  Deferred.doneUnsafe(branchDone, Exit.succeed(undefined));
                }
              }
            });

            // 2. Start a persistent Agent Task via BotAgentTasks.action.
            const started = yield* channels.agentTasks.action({
              _tag: "start",
              agentId: designBot.id,
              title: "Audit Auth",
              brief: "Check token verification",
            });
            expect(started._tag).toBe("task");
            if (started._tag !== "task") return;
            firstTaskId = started.task.id;
            trackedDeliveryId =
              channels.agentTasks.latestDelivery(started.task.id)?.deliveryId ?? "";
            expect(trackedDeliveryId.length).toBeGreaterThan(0);

            const turn1 = yield* Queue.take(threads.startedTurns);
            expect(channels.agentTasks.get(started.task.id)?.state).toBe("running");

            threads.finish(turn1.turnId, "Auth verification passed.");
            yield* Deferred.await(firstDone);
            expect(channels.agentTasks.get(started.task.id)?.outcome).toBe("completed");
            expect(channels.agentTasks.messages(started.task.id).map((m) => m.text)).toContain(
              "Auth verification passed.",
            );
            expect(observedMailboxStatusOnEvent.length).toBeGreaterThan(0);
            expect(observedMailboxStatusOnEvent.every((status) => status === "completed")).toBe(
              true,
            );

            // 3. Branch from main DM chat and verify copied history is injected into first turn prompt.
            const branched = yield* channels.agentTasks.action({
              _tag: "branch",
              agentId: designBot.id,
              sourceThreadId: dmThreadId,
              messageId: "dm-m2",
              title: "Q4 Launch Branch",
              brief: "Draft the launch checklist",
            });
            expect(branched._tag).toBe("task");
            if (branched._tag !== "task") return;
            branchTaskId = branched.task.id;

            const branchTurn = yield* Queue.take(threads.startedTurns);
            const branchStart = [...threads.turns.values()].find(
              (entry) => entry.turnId === branchTurn.turnId,
            );
            expect(branchStart?.prompt).toContain("Earlier DM context: target Q4 launch");
            expect(branchStart?.prompt).toContain("Draft the launch checklist");
            threads.finish(branchTurn.turnId, "Checklist ready.");
            yield* Deferred.await(branchDone);
            unsub();
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "steers and stops running Agent Tasks via queueAction('steer') and MCP stopTask (BE-2), resets memory review counter on explicit commits (BE-4), and chains finishCheck with real tool steps (BE-18)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-m1-runtime-",
          });
          const threads = fakeThreads();
          const interruptedTurns: Array<{ threadId: string; turnId: string }> = [];
          const trackedThreads: typeof threads.service = {
            ...threads.service,
            interrupt: (turn) =>
              Effect.sync(() => {
                interruptedTurns.push(turn);
              }).pipe(Effect.andThen(threads.service.interrupt(turn))),
            botChatProject: () => Effect.succeed(ProjectId.make(designBot.projectId)),
            reviewChat: () =>
              Effect.succeed([
                {
                  id: "m-1",
                  turnId: "explicit-run-1",
                  author: "user" as const,
                  text: "Remember I love dark themes",
                  createdAt: "2026-12-20T00:00:00.000Z",
                  status: "completed" as const,
                },
              ]),
          };
          const generationPrompts: string[] = [];
          let finishCheckCalls = 0;

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);
            yield* makeDeliveryRunner(channels, trackedThreads);

            // 1. BE-2: queueAction("steer") and MCP stopTask resolve Agent Task T3 threadId.
            const startedTask = yield* channels.agentTasks.action({
              _tag: "start",
              agentId: designBot.id,
              title: "Refactor parser",
              brief: "Start refactoring",
            });
            expect(startedTask._tag).toBe("task");
            if (startedTask._tag !== "task") return;
            const taskTurn = yield* Queue.take(threads.startedTurns);

            // Queue a follow-up delivery and steer it into the active Agent Task turn.
            const queued = yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "Focus on lexer first",
            });
            const queuedId = queued.deliveries[0]!.id;
            const steered = yield* channels.queueControls.action({
              _tag: "steer",
              agentId: designBot.id,
              deliveryId: queuedId,
            });
            expect(steered._tag).toBe("steered");
            if (steered._tag === "steered") {
              expect(steered.outcome).toBe("accepted");
            }
            expect(yield* Deferred.await(threads.steered)).toEqual({
              threadId: taskTurn.threadId,
              text: "Focus on lexer first",
            });

            // Stop the running Agent Task through stopMcpTask (passing agentTask.id).
            yield* channels.stopMcpTask({
              agentId: designBot.id,
              taskId: startedTask.task.id,
            });
            expect(interruptedTurns).toEqual([
              expect.objectContaining({
                threadId: taskTurn.threadId,
                turnId: taskTurn.turnId,
              }),
            ]);
            threads.finishWithMessages(taskTurn.turnId, [], "interrupted");
            yield* Effect.yieldNow;

            // 2. BE-4: Explicit memory commit in a DM run resets review counter (single finishTurn).
            const dmThread = ThreadId.make("dm-explicit-commit");
            const staged = channels.botMemories.actions.handleTool(
              {
                threadId: dmThread,
                turnId: "explicit-run-1",
                callId: "call-explicit-1",
                namespace: null,
                tool: "remember",
                arguments: {
                  text: "Prefers dark themes",
                  inclusion: "essential",
                },
              },
              designBot.id,
            );
            expect(staged?.success).toBe(true);
            yield* Queue.offer(threads.finishedRuns, {
              id: "explicit-run-1",
              status: "completed",
              threadId: dmThread,
            });
            yield* Queue.offer(threads.finishedRuns, {
              id: "explicit-run-2",
              status: "completed",
              threadId: dmThread,
            });
            yield* Queue.offer(threads.finishedRuns, {
              id: "explicit-run-3",
              status: "completed",
              threadId: dmThread,
            });
            yield* TestClock.adjust("16 minutes");
            yield* Effect.yieldNow;
            // Turn 1 had an explicit commit (resetting turns to 0), so only 2 unreviewed turns remain (< 3).
            expect(
              generationPrompts.filter((prompt) => prompt.includes("Remember I love dark themes")),
            ).toHaveLength(0);

            // 3. BE-18: Ordinary completed turn with tool steps runs finishCheck with real steps and chains turn 2.
            const task2 = yield* channels.agentTasks.action({
              _tag: "start",
              agentId: designBot.id,
              title: "Update docs",
              brief: "Update both README and CHANGELOG",
            });
            expect(task2._tag).toBe("task");
            if (task2._tag !== "task") return;
            const turnA = yield* Queue.take(threads.startedTurns);
            yield* Queue.offer(threads.updates, {
              id: TurnItemId.make("cmd-1"),
              threadId: ThreadId.make(turnA.threadId),
              runId: RunId.make(turnA.turnId),
              ordinal: 1,
              type: "command_execution",
              status: "completed",
              input: "echo updating README",
              output: "updated README.md",
              startedAt: DateTime.makeUnsafe("2026-12-20T00:00:00.000Z"),
              updatedAt: DateTime.makeUnsafe("2026-12-20T00:00:01.000Z"),
              completedAt: DateTime.makeUnsafe("2026-12-20T00:00:01.000Z"),
            } as unknown as OrchestrationV2TurnItem);
            yield* Effect.yieldNow;
            threads.finish(turnA.turnId, "Updated README.md.");

            // Finish check ran and triggered continuation turn 2 on the same chain.
            const turnB = yield* Queue.take(threads.startedTurns);
            expect(finishCheckCalls).toBe(1);
            expect(generationPrompts.at(-1)).toContain("echo updating README");
            expect(generationPrompts.at(-1)).toContain("Update both README and CHANGELOG");

            yield* Queue.offer(threads.updates, {
              id: TurnItemId.make("cmd-2"),
              threadId: ThreadId.make(turnB.threadId),
              runId: RunId.make(turnB.turnId),
              ordinal: 2,
              type: "command_execution",
              status: "completed",
              input: "echo updating CHANGELOG",
              output: "updated CHANGELOG.md",
              startedAt: DateTime.makeUnsafe("2026-12-20T00:00:02.000Z"),
              updatedAt: DateTime.makeUnsafe("2026-12-20T00:00:03.000Z"),
              completedAt: DateTime.makeUnsafe("2026-12-20T00:00:03.000Z"),
            } as unknown as OrchestrationV2TurnItem);
            yield* Effect.yieldNow;
            threads.finish(turnB.turnId, "Updated CHANGELOG.md as well.");
            yield* Effect.yieldNow;
            // Turn 2's finishCheck saw continuations=1 and earlierGaps from turn 1 (chained === true).
            expect(finishCheckCalls).toBe(2);
            const turn2FinishPrompt = generationPrompts.at(-1) ?? "";
            expect(turn2FinishPrompt).toContain("Update both README and CHANGELOG");
            expect(turn2FinishPrompt).toContain("Also update CHANGELOG.md.");
            expect(turn2FinishPrompt).toContain("continued automatically 1 times");

            // 4. BE-18: Non-task user DM continuation reuses the same T3 threadId (never spawns a blank new thread).
            yield* channels.mailbox.enqueue({
              sender: { kind: "user" },
              recipientAgentIds: [designBot.id],
              text: "Check staging logs",
            });
            channels.service.hooks.schedule(designBot.id);
            const dmTurn1 = yield* Queue.take(threads.startedTurns);
            threads.finish(dmTurn1.turnId, "Let me now check the staging logs.");
            const dmTurn2 = yield* Queue.take(threads.startedTurns);
            expect(dmTurn2.threadId).toBe(dmTurn1.threadId);
            threads.finish(dmTurn2.turnId, "Staging logs are clean.");
            yield* Effect.yieldNow;
          }).pipe(
            Effect.scoped,
            Effect.provide(
              channelsAt(baseDir, { openbotSkillLearning: "off" }, [], {
                generateTranscriptionPostProcessing: ({ prompt }) => {
                  generationPrompts.push(prompt);
                  if (prompt.includes("OpenBot finish check")) {
                    finishCheckCalls += 1;
                    if (finishCheckCalls === 1) {
                      return Effect.succeed({
                        transcription: JSON.stringify({
                          verdict: "continue",
                          missing: "Also update CHANGELOG.md.",
                        }),
                      });
                    }
                    return Effect.succeed({
                      transcription: JSON.stringify({ verdict: "done" }),
                    });
                  }
                  return Effect.succeed({ transcription: JSON.stringify({ operations: [] }) });
                },
              }),
            ),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "drains external IM queue entries across >2 sequential messages, propagates merged queued text, and triggers BotFollowUps.onTurnCompleted on user DM completion",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-m8-queue-fu-" });
          const threads = fakeThreads();
          const originalFetch = globalThis.fetch;
          globalThis.fetch = (async (input) => {
            const url = String(input);
            if (url.includes("/getMe")) {
              return new Response(JSON.stringify({ ok: true, result: { username: "tg_m8" } }), {
                status: 200,
              });
            }
            if (url.includes("/sendMessage") || url.includes("/editMessageText")) {
              return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), {
                status: 200,
              });
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }) as typeof fetch;

          try {
            yield* Effect.gen(function* () {
              const channels = yield* OpenBotChannels;
              channels.bots.upsert({ ...designBot, taskLimit: 1 });
              yield* makeDeliveryRunner(channels, threads.service);

              // Connect Telegram through OpenBotChannels so onInboundMessage uses real ExternalImBridge queue admission
              yield* channels.messaging.action({
                _tag: "connect",
                platform: "telegram",
                name: "M8 Telegram",
                token: "123:m8test",
                signingSecret: "m8-secret",
                botId: designBot.id,
              });
              const connId = channels.messaging.snapshot().connections[0]!.id;
              const sendTg = (messageId: number, text: string) =>
                channels.messaging.receiveTelegramWebhook(
                  connId,
                  new TextEncoder().encode(
                    JSON.stringify({
                      message: {
                        message_id: messageId,
                        chat: { id: 7777 },
                        from: { id: 88, username: "alice" },
                        text,
                      },
                    }),
                  ),
                  "m8-secret",
                );

              // 1. >2 sequential external DMs from the same author must all succeed without hitting stale AUTHOR_QUEUE_LIMIT
              for (const idx of [1, 2, 3]) {
                expect((yield* sendTg(idx, `sequential ping ${idx}`)).status).toBe(200);
                const turn = yield* Queue.take(threads.startedTurns);
                expect(turn.prompt).toContain(`sequential ping ${idx}`);
                threads.finish(turn.turnId, `reply ${idx}`);
                yield* TestClock.adjust("50 millis");
              }

              // 2. Genuine queued merge: 1 running + 1 queued + 3rd message merges into the queued mailbox delivery
              expect((yield* sendTg(10, "batch item one")).status).toBe(200);
              const runningTurn = yield* Queue.take(threads.startedTurns);
              expect(runningTurn.prompt).toContain("batch item one");

              expect((yield* sendTg(11, "batch item two")).status).toBe(200);
              expect((yield* sendTg(12, "batch item three merged")).status).toBe(200);
              yield* Effect.yieldNow;

              threads.finish(runningTurn.turnId, "done batch one");
              const mergedTurn = yield* Queue.take(threads.startedTurns);
              expect(mergedTurn.prompt).toContain("batch item two");
              expect(mergedTurn.prompt).toContain("batch item three merged");
              threads.finish(mergedTurn.turnId, "done merged");
              yield* TestClock.adjust("50 millis");

              // 3. Completing a local user DM turn enqueues a pending follow-up signal via BotFollowUps.onTurnCompleted
              const baseFollowUpSettings = channels.followUps.snapshot().settings;
              yield* channels.followUps.action({
                _tag: "updateSettings",
                settings: {
                  ...baseFollowUpSettings,
                  enabled: true,
                  agentIds: [designBot.id],
                },
              });
              yield* channels.mailbox.enqueue({
                sender: { kind: "user" },
                recipientAgentIds: [designBot.id],
                text: "I will send the Q4 budget report to Alice by Friday.",
              });
              channels.service.hooks.schedule(designBot.id);
              const fuTurn = yield* Queue.take(threads.startedTurns);
              threads.finish(fuTurn.turnId, "Noted.");
              yield* TestClock.adjust("50 millis");

              const row = channels.database.connection
                .prepare("SELECT state_json FROM proactive_follow_ups WHERE member_id = ?")
                .get("local") as { state_json?: string } | undefined;
              expect(row?.state_json).toBeTruthy();
              const persisted = JSON.parse(row!.state_json!) as {
                pendingSignals?: Array<{ agentId: string; text: string }>;
              };
              expect(
                persisted.pendingSignals?.some(
                  (sig) =>
                    sig.agentId === designBot.id &&
                    sig.text.includes("I will send the Q4 budget report to Alice by Friday."),
                ),
              ).toBe(true);
            }).pipe(
              Effect.scoped,
              Effect.provide(
                Layer.mergeAll(
                  channelsAt(baseDir),
                  ServerSecretStore.layer.pipe(
                    Layer.provideMerge(
                      ServerConfig.layerTest(baseDir, baseDir).pipe(
                        Layer.provideMerge(
                          Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            );
          } finally {
            globalThis.fetch = originalFetch;
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "blocks scan/recover/take during Safe Mode, routes self task reports to main DM, reports failed tasks, and clears external IM status posts on empty completion",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-r2-core-runtime-" });
          const threads = fakeThreads();
          const startCalls: Array<{
            readonly thread: string | undefined;
            readonly threadKey: string;
            readonly teammateMessage: boolean | undefined;
            readonly prompt: string;
          }> = [];
          const wrappedThreads: typeof threads.service = {
            ...threads.service,
            routineChats: () =>
              Effect.succeed({
                prefix: "chat-",
                threadId: "t3-main-dm-chat",
                available: new Set(["t3-main-dm-chat"]),
              }),
            start: (input) => {
              startCalls.push({
                thread: input.thread,
                threadKey: input.threadKey,
                teammateMessage: input.teammateMessage,
                prompt: input.prompt,
              });
              return threads.service.start(input);
            },
          };

          const originalFetch = globalThis.fetch;
          const deletedMessages: number[] = [];
          globalThis.fetch = (async (input, init) => {
            const url = String(input);
            if (url.includes("/getMe")) {
              return new Response(JSON.stringify({ ok: true, result: { username: "tg_r2" } }), {
                status: 200,
              });
            }
            if (url.includes("/sendMessage")) {
              return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
                status: 200,
              });
            }
            if (url.includes("/deleteMessage")) {
              const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
              if (typeof body.message_id === "number") deletedMessages.push(body.message_id);
              return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          }) as typeof fetch;

          try {
            yield* Effect.gen(function* () {
              const channels = yield* OpenBotChannels;
              channels.bots.upsert(designBot);
              let safeMode = true;
              const runner = yield* makeDeliveryRunner(channels, wrappedThreads, {
                isSafeMode: () => safeMode,
              });

              // 1. Safe Mode blocks scan/recover/take while active
              yield* channels.mailbox.enqueue({
                sender: { kind: "user" },
                recipientAgentIds: [designBot.id],
                text: "Hold while safe mode is active",
              });
              yield* runner.recover();
              yield* runner.scan;
              yield* TestClock.adjust("50 millis");
              expect(startCalls).toHaveLength(0);

              safeMode = false;
              yield* runner.scan;
              const firstTurn = yield* Queue.take(threads.startedTurns);
              expect(firstTurn.prompt).toContain("Hold while safe mode is active");
              threads.finish(firstTurn.turnId, "Released after safe mode");
              yield* TestClock.adjust("50 millis");

              // 2. Self task report routes into the bot's main DM chat thread (not inbox- / JSON)
              startCalls.length = 0;
              yield* channels.mailbox.enqueue({
                sender: { kind: "agent", agentId: designBot.id },
                recipientAgentIds: [designBot.id],
                senderTaskId: "task-self-1",
                text: 'Task "Audit" completed:\n\nAll green.',
                expectsReply: false,
              });
              channels.service.hooks.schedule(designBot.id);
              const reportTurn = yield* Queue.take(threads.startedTurns);
              expect(startCalls[0]?.thread).toBe("t3-main-dm-chat");
              expect(startCalls[0]?.teammateMessage).toBe(false);
              expect(startCalls[0]?.prompt).toBe('Task "Audit" completed:\n\nAll green.');
              threads.finish(reportTurn.turnId, "Acknowledged.");
              yield* TestClock.adjust("50 millis");

              // 3. Failed agent task reports failure back to main chat via markCompleted({ turnId }) + recordDeliveryAnswer
              const createdTask = yield* channels.agentTasks.startFromAgentTool({
                agentId: designBot.id,
                title: "Failing Background Task",
                brief: "Trigger failure",
                inExecutionThread: false,
              });
              const taskTurn = yield* Queue.take(threads.startedTurns);
              threads.lose(taskTurn.turnId, "Provider exploded");
              yield* TestClock.adjust("50 millis");
              const failedTask = channels.agentTasks.get(createdTask.id);
              expect(failedTask?.outcome).toBe("failed");
              expect(failedTask?.error).toContain("Provider exploded");
              const failureReportTurn = yield* Queue.take(threads.startedTurns);
              expect(failureReportTurn.prompt).toContain("Failing Background Task");
              expect(failureReportTurn.prompt).toContain("Provider exploded");
              threads.finish(failureReportTurn.turnId, "Reported failure.");
              yield* TestClock.adjust("50 millis");

              // 4. External IM turn completing with empty text deletes its status message cleanly
              yield* channels.messaging.action({
                _tag: "connect",
                platform: "telegram",
                name: "R2 Telegram",
                token: "123:r2test",
                signingSecret: "r2-secret",
                botId: designBot.id,
              });
              const connId = channels.messaging.snapshot().connections[0]!.id;
              expect(
                (yield* channels.messaging.receiveTelegramWebhook(
                  connId,
                  new TextEncoder().encode(
                    JSON.stringify({
                      message: {
                        message_id: 501,
                        chat: { id: 8888 },
                        from: { id: 99, username: "bob" },
                        text: "Silent check",
                      },
                    }),
                  ),
                  "r2-secret",
                )).status,
              ).toBe(200);
              const extTurn = yield* Queue.take(threads.startedTurns);
              threads.finishWithMessages(extTurn.turnId, [], "completed");
              yield* TestClock.adjust("50 millis");
              expect(deletedMessages).toContain(99);
              expect(channels.externalImBridge.findActiveRun(designBot.id, extTurn.threadId)).toBe(
                null,
              );
            }).pipe(
              Effect.scoped,
              Effect.provide(
                Layer.mergeAll(
                  channelsAt(baseDir),
                  ServerSecretStore.layer.pipe(
                    Layer.provideMerge(
                      ServerConfig.layerTest(baseDir, baseDir).pipe(
                        Layer.provideMerge(
                          Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            );
          } finally {
            globalThis.fetch = originalFetch;
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "BE-13/BE-40/BE-43: runs persistent workflow builder thread, records classified provider failures, and forwards approval_request to External IM",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-runner-d1s1-" });
          const threads = fakeThreads();
          const startCalls: Array<{
            readonly thread: string | undefined;
            readonly prompt: string;
            readonly attachmentsCount: number;
          }> = [];
          const approvalResponses: Array<{
            readonly requestId: string;
            readonly decision: string;
          }> = [];
          const wrappedThreads: typeof threads.service = {
            ...threads.service,
            start: (input) => {
              startCalls.push({
                thread: input.thread,
                prompt: input.prompt,
                attachmentsCount: input.attachments.length,
              });
              return threads.service.start(input);
            },
            localAttention: () =>
              Effect.succeed([
                {
                  kind: "approval" as const,
                  id: RuntimeRequestId.make("req-ext-im-1"),
                  threadId: ThreadId.make("thread-ext-im-placeholder"),
                  approval: {
                    kind: "command",
                    turnId: "turn-ext-1",
                    command: "npm run build",
                    cwd: "/tmp",
                    reason: "Run build",
                    grantRoot: null,
                    permissions: null,
                  },
                  respond: (decision) =>
                    Effect.sync(() => {
                      approvalResponses.push({ requestId: "req-ext-im-1", decision });
                    }),
                },
              ]),
          };

          const postedMessages: Array<{ readonly text: string; readonly replyMarkup?: unknown }> =
            [];
          const editedMessages: Array<{ readonly text: string }> = [];
          const originalFetch = globalThis.fetch;
          let telegramMsgSeq = 200;
          globalThis.fetch = (async (input, init) => {
            const url = typeof input === "string" ? input : input.toString();
            const parsedBody =
              typeof init?.body === "string"
                ? (JSON.parse(init.body) as Record<string, unknown>)
                : {};
            if (url.includes("/getMe")) {
              return new Response(
                JSON.stringify({ ok: true, result: { id: 77, username: "d1bot" } }),
                { status: 200 },
              );
            }
            if (url.includes("/sendMessage")) {
              telegramMsgSeq += 1;
              postedMessages.push({
                text: String(parsedBody.text ?? ""),
                ...(parsedBody.reply_markup ? { replyMarkup: parsedBody.reply_markup } : {}),
              });
              return new Response(
                JSON.stringify({ ok: true, result: { message_id: telegramMsgSeq } }),
                { status: 200 },
              );
            }
            if (url.includes("/editMessageText")) {
              editedMessages.push({ text: String(parsedBody.text ?? "") });
              return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
            }
            return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
          }) as typeof fetch;

          try {
            yield* Effect.gen(function* () {
              const channels = yield* OpenBotChannels;
              channels.bots.upsert(designBot);
              let activeExternalThreadId: ThreadId = ThreadId.make("thread-ext-im-placeholder");
              const runnerThreads: typeof threads.service = {
                ...wrappedThreads,
                localAttention: () =>
                  Effect.succeed([
                    {
                      kind: "approval" as const,
                      id: RuntimeRequestId.make("req-ext-im-1"),
                      threadId: activeExternalThreadId,
                      approval: {
                        kind: "command",
                        turnId: "turn-ext-1",
                        command: "npm run build",
                        cwd: "/tmp",
                        reason: "Run build",
                        grantRoot: null,
                        permissions: null,
                      },
                      respond: (decision) =>
                        Effect.sync(() => {
                          approvalResponses.push({ requestId: "req-ext-im-1", decision });
                        }),
                    },
                  ]),
              };
              yield* makeDeliveryRunner(channels, runnerThreads);

              // 1. [BE-13] Workflow AI Builder dispatches through persistent thread and reuses it across turns.
              const wfAct = channels.workflows.action(channels.webhooks);
              const createdWf = yield* wfAct({
                _tag: "create",
                title: "Persistent Builder Flow",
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
              expect(createdWf._tag).toBe("created");
              if (createdWf._tag !== "created") return;

              const turn1Fiber = yield* wfAct({
                _tag: "builderSend",
                workflowId: createdWf.workflowId,
                text: "Add a summary output step",
              }).pipe(Effect.forkChild);
              const builderTurn1 = yield* Queue.take(threads.startedTurns);
              expect(startCalls.at(-1)?.thread).toBeUndefined();
              threads.finish(
                builderTurn1.turnId,
                JSON.stringify({
                  reply: "Added output node.",
                  graph: {
                    nodes: [
                      {
                        id: "trig-1",
                        kind: "trigger",
                        at: { x: 0, y: 0 },
                        fields: { trigger: "manual" },
                      },
                      {
                        id: "out-1",
                        kind: "output",
                        at: { x: 240, y: 0 },
                        fields: { target: "notify" },
                      },
                    ],
                    edges: [{ id: "e-1", from: "trig-1", to: "out-1", type: "text" }],
                    strokes: [],
                  },
                }),
              );
              const state1 = yield* Fiber.join(turn1Fiber);
              expect(state1._tag).toBe("builderState");

              const turn2Fiber = yield* wfAct({
                _tag: "builderSend",
                workflowId: createdWf.workflowId,
                text: "Rename it to final report",
              }).pipe(Effect.forkChild);
              const builderTurn2 = yield* Queue.take(threads.startedTurns);
              expect(startCalls.at(-1)?.thread).toBe(builderTurn1.threadId);
              threads.finish(builderTurn2.turnId, JSON.stringify({ reply: "Kept graph as is." }));
              const state2 = yield* Fiber.join(turn2Fiber);
              expect(state2._tag).toBe("builderState");

              // Invalid builderRuntime provider is rejected instead of silently ignored.
              yield* wfAct({
                _tag: "builderRuntime",
                workflowId: createdWf.workflowId,
                provider: "nonexistent-provider",
                model: "bogus-model",
                reasoningEffort: null,
              });
              const invalidRuntimeRes = yield* wfAct({
                _tag: "builderSend",
                workflowId: createdWf.workflowId,
                text: "Should refuse invalid provider",
              });
              expect(invalidRuntimeRes._tag).toBe("builderState");
              if (invalidRuntimeRes._tag === "builderState") {
                expect(invalidRuntimeRes.error).toContain("Unknown workflow builder provider");
              }

              // 2. [BE-40] Provider failure records classified hold in BotUsageLimits.recordFailure().
              yield* channels.mailbox.enqueue({
                sender: { kind: "user" },
                recipientAgentIds: [designBot.id],
                text: "Trigger auth failure",
              });
              channels.service.hooks.schedule(designBot.id);
              const failTurn = yield* Queue.take(threads.startedTurns);
              threads.lose(failTurn.turnId, "HTTP 401 unauthorized invalid api key");
              yield* TestClock.adjust("50 millis");
              const statusAfterFail = channels.limits.status();
              expect(statusAfterFail.failedModels.some((m) => m.failureClass === "refused")).toBe(
                true,
              );
              const designModel = channels.bots.profile(designBot.id)?.modelSelection;
              if (designModel) {
                channels.limits.credentialChanged(designModel.instanceId);
              }

              // 3. [BE-43] Provider approval_request forwards to active External IM thread and resolves on user reply.
              yield* channels.approvalAutomation.action({
                _tag: "setAgent",
                agentId: designBot.id,
                autoApprove: false,
              });
              yield* channels.messaging.action({
                _tag: "connect",
                platform: "telegram",
                name: "Approval Telegram",
                token: "123:approval-test",
                signingSecret: "approval-secret",
                botId: designBot.id,
              });
              const connId = channels.messaging.snapshot().connections[0]!.id;
              expect(
                (yield* channels.messaging.receiveTelegramWebhook(
                  connId,
                  new TextEncoder().encode(
                    JSON.stringify({
                      message: {
                        message_id: 701,
                        chat: { id: 9999 },
                        from: { id: 42, username: "alice" },
                        text: "Deploy release",
                      },
                    }),
                  ),
                  "approval-secret",
                )).status,
              ).toBe(200);
              const extTurn = yield* Queue.take(threads.startedTurns);
              activeExternalThreadId = ThreadId.make(extTurn.threadId);
              yield* TestClock.adjust("50 millis");
              const nowDt = yield* DateTime.now;
              yield* Queue.offer(threads.updates, {
                id: TurnItemId.make("item-approval-ext-1"),
                threadId: activeExternalThreadId,
                runId: RunId.make(extTurn.turnId),
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "pending",
                title: "rm -rf build && npm run build",
                startedAt: nowDt,
                completedAt: null,
                updatedAt: nowDt,
                type: "approval_request",
                requestId: RuntimeRequestId.make("req-ext-im-1"),
                requestKind: "command",
                prompt: "Run build command?",
              });
              yield* TestClock.adjust("50 millis");
              expect(
                postedMessages.some((msg) => msg.text.includes("Approval needed (Run command)")),
              ).toBe(true);
              expect(channels.externalImBridge.listPendingApprovals()).toHaveLength(1);

              // User replies "approve" in External IM chat -> resolves provider approval!
              expect(
                (yield* channels.messaging.receiveTelegramWebhook(
                  connId,
                  new TextEncoder().encode(
                    JSON.stringify({
                      message: {
                        message_id: 702,
                        chat: { id: 9999 },
                        from: { id: 42, username: "alice" },
                        text: "approve",
                      },
                    }),
                  ),
                  "approval-secret",
                )).status,
              ).toBe(200);
              yield* TestClock.adjust("50 millis");
              expect(approvalResponses).toEqual([
                { requestId: "req-ext-im-1", decision: "accept" },
              ]);
              expect(channels.externalImBridge.listPendingApprovals()).toHaveLength(0);
              expect(editedMessages.some((m) => m.text.includes("Approved"))).toBe(true);

              threads.finish(extTurn.turnId, "Deployed!");
              yield* TestClock.adjust("50 millis");
            }).pipe(
              Effect.scoped,
              Effect.provide(
                Layer.mergeAll(
                  channelsAt(baseDir),
                  ServerSecretStore.layer.pipe(
                    Layer.provideMerge(
                      ServerConfig.layerTest(baseDir, baseDir).pipe(
                        Layer.provideMerge(
                          Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            );
          } finally {
            globalThis.fetch = originalFetch;
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
