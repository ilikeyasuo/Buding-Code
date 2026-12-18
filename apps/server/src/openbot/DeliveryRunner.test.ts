import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { idleDeliveryPort } from "./channelHooks.ts";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import {
  ThreadId,
  ProjectId,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { makeBotMemoryReviews } from "./BotMemoryReviews.ts";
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

          expect(prompts[0]).toContain("<openbot_channel_style>");
          expect(prompts[0]).toContain("openbot.channel_reply");
          expect(prompts[0]).toContain("A request allows 4 member replies.");
          expect(prompts[1]).toContain("add a footer");
          expect(prompts[1]).not.toContain("draft the settings page");
          expect(prompts[1]).not.toContain("<openbot_channel_style>");
          expect(prompts[2]).toContain("and a header");
          expect(prompts[2]).toContain("draft the settings page");
          expect(prompts[2]).toContain("<openbot_channel_style>");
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
});
