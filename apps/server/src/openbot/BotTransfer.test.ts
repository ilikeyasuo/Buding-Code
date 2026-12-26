// oxlint-disable-next-line effecttsgo/node-builtin-import -- Local HTTP listener for copyToRemote integration test.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotBotError } from "@t3tools/contracts/openbot";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import { unzipSync, zipSync } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  makeBotTransfer,
  safeUnzipArchive,
  validateWebhookRoutineTrigger,
  writeTransferFileSafely,
} from "./BotTransfer.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot } from "./OpenBotChannels.testkit.ts";

const makeTestActions = (
  channels: OpenBotChannels["Service"],
  fs: FileSystem.FileSystem,
  path: Path.Path,
  baseDir: string,
) => {
  const instructionsByBot = new Map<string, string>();
  let nextBotSeq = 1;
  return {
    instructionsByBot,
    actions: {
      create: Effect.fn("Test.createBot")(function* (input: {
        readonly name: string;
        readonly title?: string | undefined;
      }) {
        const id = `bot-imported-${nextBotSeq++}`;
        const workspacePath = path.join(baseDir, "bots", id);
        yield* fs.makeDirectory(workspacePath, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new OpenBotBotError({
                reason: "failed",
                message: `mkdir failed: ${String(cause)}`,
              }),
          ),
        );
        channels.bots.upsert({
          ...designBot,
          id,
          name: input.name,
          title: input.title ?? "",
          projectId: `proj-${id}`,
          workspacePath,
        });
        return { id, name: input.name, workspacePath };
      }),
      readInstructions: (botId: string) =>
        Effect.succeed({ text: instructionsByBot.get(botId) ?? "" }),
      saveInstructions: (input: { readonly botId: string; readonly text: string }) =>
        Effect.sync(() => {
          instructionsByBot.set(input.botId, input.text);
        }),
    },
  };
};

describe("OpenBot Full Instance Transfer", () => {
  it.effect(
    "round-trips bots, files, channel messages, DM history, and server preferences with session isolation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-transfer-" });

          const outcome = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const settingsService = yield* ServerSettingsService;
            const { instructionsByBot, actions: fakeActions } = makeTestActions(
              channels,
              fs,
              path,
              baseDir,
            );

            const transfer = yield* makeBotTransfer(channels, fakeActions).pipe(
              Effect.provide(SecureRandom.layerWebCrypto),
            );

            // Seed bot with workspace file, instructions, memory, routine, DM history, channel + messages, and preferences
            const botDir = path.join(baseDir, "bots", designBot.id);
            yield* fs.makeDirectory(path.join(botDir, "notes"), { recursive: true });
            yield* fs.writeFileString(path.join(botDir, "notes", "spec.txt"), "Design spec v1");
            channels.bots.upsert({ ...designBot, workspacePath: botDir });
            instructionsByBot.set(designBot.id, "Always respond with structured bullets.");
            channels.botMemories.createWithInclusion(
              designBot.id,
              "Primary accent is indigo",
              "essential",
            );
            channels.agentRoutines.create({
              agentId: designBot.id,
              name: "Daily Standup",
              instruction: "Summarize design updates",
              schedule: { kind: "daily", time: "09:00" },
              timezone: "UTC",
              active: true,
            });

            // Seed a DM conversation history thread in projection_threads + projection_thread_messages
            const db = channels.database.connection;
            const dmThreadId = "dm-thread-seed-1";
            db.prepare(
              "INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence) VALUES (?, ?, ?, NULL, ?, ?, 0)",
            ).run(
              dmThreadId,
              designBot.id,
              "Design Review DM",
              "2026-12-10T10:00:00.000Z",
              "2026-12-10T10:01:00.000Z",
            );
            db.prepare(
              "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence) VALUES (?, ?, NULL, ?, ?, NULL, ?, ?, ?, 0)",
            ).run(
              dmThreadId,
              "dm-msg-1",
              "user",
              "completed",
              "2026-12-10T10:00:00.000Z",
              1,
              JSON.stringify({
                id: "dm-msg-1",
                author: "user",
                text: "Can you audit the sidebar spacing?",
                createdAt: "2026-12-10T10:00:00.000Z",
                status: "completed",
              }),
            );
            db.prepare(
              "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence) VALUES (?, ?, NULL, ?, ?, NULL, ?, ?, ?, 0)",
            ).run(
              dmThreadId,
              "dm-msg-2",
              "assistant",
              "completed",
              "2026-12-10T10:01:00.000Z",
              2,
              JSON.stringify({
                id: "dm-msg-2",
                author: "assistant",
                text: "Sure, I recommend 12px horizontal padding.",
                createdAt: "2026-12-10T10:01:00.000Z",
                status: "completed",
                replyToMessageId: "dm-msg-1",
              }),
            );

            // Seed channel with two messages (member request + bot reply with replyToMessageId & reaction)
            yield* channels.service.command(
              {
                type: "save",
                operationId: "op-seed-channel",
                channelId: "channel-seed-1",
                draft: {
                  name: "design-team",
                  title: "Design Team",
                  instructions: "Coordinate visuals",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              { id: OPENBOT_LOCAL_MEMBER_ID, name: "You" },
            );
            channels.service.store.update(channels.service.store.get("channel-seed-1"), {
              messages: [
                {
                  id: "ch-msg-1",
                  channelId: "channel-seed-1",
                  sequence: 0,
                  author: { kind: "member", id: OPENBOT_LOCAL_MEMBER_ID, name: "You" },
                  taskId: null,
                  superseded: false,
                  message: {
                    id: "ch-msg-1",
                    author: "user",
                    text: "Kick off the design refresh",
                    createdAt: "2026-12-10T11:00:00.000Z",
                    status: "completed",
                  },
                },
                {
                  id: "ch-msg-2",
                  channelId: "channel-seed-1",
                  sequence: 0,
                  author: { kind: "agent", id: designBot.id, name: designBot.name },
                  taskId: null,
                  superseded: false,
                  message: {
                    id: "ch-msg-2",
                    author: "assistant",
                    text: "On it! Drafting wireframes now.",
                    createdAt: "2026-12-10T11:02:00.000Z",
                    status: "completed",
                    replyToMessageId: "ch-msg-1",
                    reaction: "👍",
                    reactions: [{ emoji: "🎉", actor: { kind: "agent", agentId: designBot.id } }],
                  },
                },
              ],
            });

            // Seed sidebar folder + OpenBot server preferences
            const layoutAfterCreate = yield* channels.sidebar.mutate(
              { type: "create", name: "Design Ops" },
              channels.sidebarChatIds(),
            );
            const designFolderId = layoutAfterCreate.sections[0]!.id;
            yield* channels.sidebar.mutate(
              { type: "assign", agentId: designBot.id, sectionId: designFolderId },
              channels.sidebarChatIds(),
            );
            yield* settingsService.updateSettings({
              openbotSkillLearning: "ask",
              openbotMemoryReviewInterval: 40,
            });

            const viewer = { id: OPENBOT_LOCAL_MEMBER_ID, name: "You", admin: true };
            const summary = yield* transfer({ _tag: "summary" }, "session-a", viewer);
            expect(summary._tag).toBe("summary");
            if (summary._tag === "summary") {
              expect(summary.agents).toHaveLength(1);
              expect(summary.agents[0]?.memoryCount).toBe(1);
              expect(summary.agents[0]?.routineCount).toBe(1);
              expect(summary.agents[0]?.fileCount).toBeGreaterThanOrEqual(1);
              expect(summary.channelCount).toBe(1);
            }

            const exported = yield* transfer(
              {
                _tag: "export",
                agentIds: [designBot.id],
                includeFiles: true,
                includeChannels: true,
                includeChannelMessages: true,
                includeHistory: true,
                includeWorkflows: true,
                includeSettings: true,
                includeServerPreferences: true,
              },
              "session-a",
              viewer,
            );
            expect(exported._tag).toBe("exported");
            const exportToken = exported._tag === "exported" ? exported.token : "";
            const exportSize = exported._tag === "exported" ? exported.size : 0;
            expect(exportSize).toBeGreaterThan(0);

            // Cross-session download must be rejected
            const stolenDownload = yield* transfer(
              { _tag: "downloadPart", token: exportToken, offset: 0, length: 65_536 },
              "session-other",
              viewer,
            ).pipe(Effect.exit);
            expect(stolenDownload._tag).toBe("Failure");

            // Download full ZIP in chunks
            const chunks: Uint8Array[] = [];
            let offset = 0;
            let done = false;
            while (!done) {
              const part = yield* transfer(
                { _tag: "downloadPart", token: exportToken, offset, length: 4096 },
                "session-a",
                viewer,
              );
              expect(part._tag).toBe("part");
              if (part._tag === "part") {
                chunks.push(part.bytes);
                offset = part.offset;
                done = part.done;
              }
            }

            // Mutate server preferences before applying so restore is verified
            yield* settingsService.updateSettings({
              openbotSkillLearning: "off",
              openbotMemoryReviewInterval: 0,
            });

            // Re-upload the exported ZIP into a fresh session
            const opened = yield* transfer(
              { _tag: "uploadOpen", size: exportSize },
              "session-b",
              viewer,
            );
            expect(opened._tag).toBe("opened");
            const uploadId = opened._tag === "opened" ? opened.uploadId : "";

            let upOffset = 0;
            for (const chunk of chunks) {
              const rec = yield* transfer(
                { _tag: "uploadPart", uploadId, offset: upOffset, bytes: chunk },
                "session-b",
                viewer,
              );
              expect(rec._tag).toBe("received");
              if (rec._tag === "received") upOffset = rec.offset;
            }

            const preview = yield* transfer({ _tag: "preview", uploadId }, "session-b", viewer);
            expect(preview._tag).toBe("preview");
            if (preview._tag !== "preview") return null;
            expect(preview.agents).toHaveLength(1);
            expect(preview.agents[0]?.nameExists).toBe(true);
            expect(preview.channels).toHaveLength(1);
            expect(preview.channels[0]?.messageCount).toBe(2);
            expect(preview.channelMessageCount).toBe(2);
            expect(preview.historyThreadCount).toBe(1);
            expect(preview.hasServerPreferences).toBe(true);

            const applied = yield* transfer(
              {
                _tag: "apply",
                token: preview.token,
                agentKeys: preview.agents.map((a) => a.key),
                channelKeys: preview.channels.map((c) => c.key),
                includeChannelMessages: true,
                includeHistory: true,
                includeWorkflows: true,
                includeSettings: true,
                includeServerPreferences: true,
                timezone: "UTC",
              },
              "session-b",
              viewer,
            );
            expect(applied._tag).toBe("applied");
            if (applied._tag !== "applied") return null;
            expect(applied.importedAgents).toHaveLength(1);
            expect(applied.importedChannels).toHaveLength(1);
            expect(applied.importedChannelMessages).toBe(2);
            expect(applied.importedHistoryThreads).toBe(1);
            expect(applied.appliedServerPreferences).toBe(true);

            const newBotId = applied.importedAgents[0]!.id;
            const newChannelId = applied.importedChannels[0]!.id;
            const restoredFile = yield* fs.readFileString(
              path.join(baseDir, "bots", newBotId, "notes", "spec.txt"),
            );
            const restoredInstructions = instructionsByBot.get(newBotId);
            const restoredMemories = channels.botMemories.list(newBotId);
            const restoredRoutines = channels.agentRoutines.list(newBotId);
            const restoredChannelMessages = channels.service.store.messages(newChannelId);
            const restoredSettings = yield* settingsService.getSettings;
            const restoredSidebar = channels.sidebar.getSnapshot();
            const restoredDmThreads = db
              .prepare("SELECT thread_id, title FROM projection_threads WHERE agent_id = ?")
              .all(newBotId);
            const restoredDmMessages =
              restoredDmThreads.length > 0
                ? db
                    .prepare(
                      "SELECT message_json FROM projection_thread_messages WHERE thread_id = ? ORDER BY ordinal ASC",
                    )
                    .all(String(restoredDmThreads[0]!.thread_id))
                : [];

            return {
              newBotId,
              restoredFile,
              restoredInstructions,
              restoredMemoriesCount: restoredMemories.length,
              restoredRoutinesCount: restoredRoutines.length,
              restoredChannelMessages,
              restoredSettings,
              restoredSidebar,
              designFolderId,
              restoredDmThreads,
              restoredDmMessages,
            };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(outcome).not.toBeNull();
          expect(outcome?.restoredFile).toBe("Design spec v1");
          expect(outcome?.restoredInstructions).toBe("Always respond with structured bullets.");
          expect(outcome?.restoredMemoriesCount).toBe(1);
          expect(outcome?.restoredRoutinesCount).toBe(1);

          // Verify channel messages survived with remapped agent author, reply link, and reactions
          expect(outcome?.restoredChannelMessages).toHaveLength(2);
          const firstMsg = outcome!.restoredChannelMessages[0]!;
          const secondMsg = outcome!.restoredChannelMessages[1]!;
          expect(firstMsg.message.text).toBe("Kick off the design refresh");
          expect(secondMsg.message.text).toBe("On it! Drafting wireframes now.");
          expect(secondMsg.author.kind).toBe("agent");
          expect(secondMsg.author.id).toBe(outcome!.newBotId);
          expect(secondMsg.message.replyToMessageId).toBe(firstMsg.id);
          expect(secondMsg.message.reaction).toBe("👍");
          expect(secondMsg.message.reactions?.[0]).toEqual({
            emoji: "🎉",
            actor: { kind: "agent", agentId: outcome!.newBotId },
          });

          // Verify DM history survived
          expect(outcome?.restoredDmThreads).toHaveLength(1);
          expect(outcome?.restoredDmThreads[0]?.title).toBe("Design Review DM");
          expect(outcome?.restoredDmMessages).toHaveLength(2);

          // Verify server preferences and sidebar folder survived
          expect(outcome?.restoredSettings.openbotSkillLearning).toBe("ask");
          expect(outcome?.restoredSettings.openbotMemoryReviewInterval).toBe(40);
          expect(outcome?.restoredSidebar.agentAssignments[outcome!.newBotId]).toBe(
            outcome?.designFolderId,
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "copies an instance directly to a remote server via copyToRemote and importZipBuffer",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-src-" });
          const targetDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-dst-" });

          // Prepare target server state + HTTP endpoint (keep scope alive for the whole test)
          const targetEnv = yield* Layer.build(channelsAt(targetDir));
          const target = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const settingsService = yield* ServerSettingsService;
            const { actions } = makeTestActions(channels, fs, path, targetDir);
            const transfer = yield* makeBotTransfer(channels, actions).pipe(
              Effect.provide(SecureRandom.layerWebCrypto),
            );
            return { channels, settingsService, transfer };
          }).pipe(Effect.provide(targetEnv));

          let seenAuthHeader: string | undefined;
          const incoming = yield* Queue.unbounded<{
            readonly bytes: Uint8Array;
            readonly options: {
              readonly includeChannelMessages: boolean;
              readonly includeHistory: boolean;
              readonly includeWorkflows: boolean;
              readonly includeSettings: boolean;
              readonly includeServerPreferences: boolean;
              readonly timezone: string;
            };
            readonly res: NodeHttp.ServerResponse;
          }>();
          yield* Effect.forever(
            Queue.take(incoming).pipe(
              Effect.flatMap(({ bytes, options, res }) =>
                target.transfer.importZipBuffer(bytes, options).pipe(
                  Effect.match({
                    onSuccess: (applied) => {
                      res.statusCode = 200;
                      res.setHeader("content-type", "application/json");
                      res.end(JSON.stringify(applied));
                    },
                    onFailure: (error) => {
                      res.statusCode = 500;
                      res.end(error.message);
                    },
                  }),
                ),
              ),
            ),
          ).pipe(Effect.forkScoped);

          const server = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: () =>
                new Promise<NodeHttp.Server>((resolve, reject) => {
                  const srv = NodeHttp.createServer((req, res) => {
                    const url = new URL(req.url ?? "/", "http://127.0.0.1");
                    if (req.method !== "POST" || url.pathname !== "/api/openbot/transfer/import") {
                      res.statusCode = 404;
                      res.end("Not found");
                      return;
                    }
                    seenAuthHeader = req.headers.authorization;
                    const chunks: Buffer[] = [];
                    req.on("data", (chunk: Buffer) => chunks.push(chunk));
                    req.on("end", () => {
                      Queue.offerUnsafe(incoming, {
                        bytes: new Uint8Array(Buffer.concat(chunks)),
                        options: {
                          includeChannelMessages:
                            url.searchParams.get("includeChannelMessages") !== "false",
                          includeHistory: url.searchParams.get("includeHistory") === "true",
                          includeWorkflows: url.searchParams.get("includeWorkflows") !== "false",
                          includeSettings: url.searchParams.get("includeSettings") !== "false",
                          includeServerPreferences:
                            url.searchParams.get("includeServerPreferences") === "true",
                          timezone: url.searchParams.get("timezone") ?? "UTC",
                        },
                        res,
                      });
                    });
                  });
                  srv.once("error", reject);
                  srv.listen(0, "127.0.0.1", () => resolve(srv));
                }),
              catch: (cause) =>
                new OpenBotBotError({
                  reason: "failed",
                  message: `Could not start local test server: ${String(cause)}`,
                }),
            }),
            (srv) =>
              Effect.promise(
                () =>
                  new Promise<void>((resolve) => {
                    srv.close(() => resolve());
                  }),
              ),
          );

          const port = (server.address() as NodeNet.AddressInfo).port;
          const targetUrl = `http://127.0.0.1:${port}`;

          // Run source server copyToRemote
          const copyResult = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const settingsService = yield* ServerSettingsService;
            const { actions } = makeTestActions(channels, fs, path, sourceDir);
            const transfer = yield* makeBotTransfer(channels, actions).pipe(
              Effect.provide(SecureRandom.layerWebCrypto),
            );

            const botDir = path.join(sourceDir, "bots", designBot.id);
            yield* fs.makeDirectory(botDir, { recursive: true });
            yield* fs.writeFileString(path.join(botDir, "brief.md"), "Remote brief");
            channels.bots.upsert({ ...designBot, workspacePath: botDir });
            yield* settingsService.updateSettings({
              openbotSkillLearning: "ask",
              openbotMemoryReviewInterval: 10,
            });
            yield* channels.service.command(
              {
                type: "save",
                operationId: "op-src-ch",
                channelId: "channel-src-1",
                draft: {
                  name: "ops",
                  title: "Ops",
                  instructions: "Ship it",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                },
              },
              { id: OPENBOT_LOCAL_MEMBER_ID, name: "You" },
            );
            channels.service.store.update(channels.service.store.get("channel-src-1"), {
              messages: [
                {
                  id: "src-msg-1",
                  channelId: "channel-src-1",
                  sequence: 0,
                  author: { kind: "member", id: OPENBOT_LOCAL_MEMBER_ID, name: "You" },
                  taskId: null,
                  superseded: false,
                  message: {
                    id: "src-msg-1",
                    author: "user",
                    text: "Hello target server",
                    createdAt: "2026-12-10T12:00:00.000Z",
                    status: "completed",
                  },
                },
              ],
            });

            const viewer = { id: OPENBOT_LOCAL_MEMBER_ID, name: "You", admin: true };

            // Insecure remote HTTP URL (non-localhost) must be rejected
            const rejected = yield* transfer(
              {
                _tag: "copyToRemote",
                targetUrl: "http://example.com",
                agentIds: [designBot.id],
                includeFiles: true,
                includeChannels: true,
                includeWorkflows: false,
                includeSettings: false,
                timezone: "UTC",
              },
              "session-src",
              viewer,
            ).pipe(Effect.exit);
            expect(rejected._tag).toBe("Failure");

            return yield* transfer(
              {
                _tag: "copyToRemote",
                targetUrl,
                authToken: "remote-secret-token",
                agentIds: [designBot.id],
                includeFiles: true,
                includeChannels: true,
                includeChannelMessages: true,
                includeHistory: true,
                includeWorkflows: false,
                includeSettings: true,
                includeServerPreferences: true,
                timezone: "UTC",
              },
              "session-src",
              viewer,
            );
          }).pipe(Effect.scoped, Effect.provide(channelsAt(sourceDir)));

          expect(seenAuthHeader).toBe("Bearer remote-secret-token");
          expect(copyResult._tag).toBe("copiedToRemote");
          if (copyResult._tag !== "copiedToRemote") return;
          expect(copyResult.targetUrl).toBe(targetUrl);
          expect(copyResult.importedAgents).toHaveLength(1);
          expect(copyResult.importedChannels).toHaveLength(1);
          expect(copyResult.importedChannelMessages).toBe(1);
          expect(copyResult.appliedServerPreferences).toBe(true);

          // Confirm target instance actually persisted everything
          const targetBotId = copyResult.importedAgents[0]!.id;
          const targetChannelId = copyResult.importedChannels[0]!.id;
          const copiedBrief = yield* fs.readFileString(
            path.join(targetDir, "bots", targetBotId, "brief.md"),
          );
          expect(copiedBrief).toBe("Remote brief");
          const targetMessages = target.channels.service.store.messages(targetChannelId);
          expect(targetMessages).toHaveLength(1);
          expect(targetMessages[0]?.message.text).toBe("Hello target server");
          const targetSettings = yield* target.settingsService.getSettings;
          expect(targetSettings.openbotSkillLearning).toBe("ask");
          expect(targetSettings.openbotMemoryReviewInterval).toBe(10);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "exports upstream openbot-transfer.json manifest with extended fields, redacts MCP secrets, and remains compatible with legacy openbot-instance.json",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-transfer-upstream-",
          });

          const outcome = yield* Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            const channels = yield* OpenBotChannels;
            const settingsService = yield* ServerSettingsService;
            const { actions } = makeTestActions(channels, fs, path, baseDir);
            const transfer = yield* makeBotTransfer(channels, actions);
            const viewer = { id: OPENBOT_LOCAL_MEMBER_ID, name: "You", admin: true };

            // Seed bot with extended OpenBot fields, shared directory, isolated channel with folders/icon, and MCP server with secret.
            const botDir = path.join(baseDir, "bots", designBot.id);
            yield* fs.makeDirectory(botDir, { recursive: true });
            const sharedDir = path.join(config.stateDir, "openbot-shared");
            yield* fs.makeDirectory(sharedDir, { recursive: true });
            yield* fs.writeFileString(path.join(sharedDir, "playbook.md"), "Shared team handbook");

            channels.bots.upsert({
              ...designBot,
              avatarHue: 185,
              avatarSeed: "seed-dana",
              busyMessageMode: "steer",
              taskLimit: 3,
              access: "full",
              additionalFolders: ["/tmp/extra-docs"],
              excludedFolders: ["node_modules"],
              workspacePath: botDir,
            });
            yield* settingsService.updateSettings({
              mcpServers: {
                github: {
                  enabled: true,
                  transport: {
                    type: "http",
                    url: "https://mcp.example.com?api_key=sk-secret-123",
                    headers: [
                      {
                        name: "Authorization",
                        value: "Bearer super-secret-token",
                        sensitive: true,
                      },
                    ],
                  },
                },
              },
            });
            yield* channels.service.command(
              {
                type: "save",
                operationId: "save-ext-ch",
                channelId: "ch-isolated",
                draft: {
                  name: "ops-room",
                  title: "Ops Room",
                  instructions: "Stay focused",
                  members: [{ agentId: designBot.id }],
                  leadAgentId: designBot.id,
                  isolated: true,
                },
              },
              { id: OPENBOT_LOCAL_MEMBER_ID, name: "You" },
            );
            channels.service.store.update(
              { ...channels.service.store.get("ch-isolated"), folders: ["/tmp/ops-workspace"] },
              {},
            );

            const exported = yield* transfer(
              {
                _tag: "export",
                agentIds: [designBot.id],
                includeFiles: true,
                includeChannels: true,
                includeChannelMessages: true,
                includeWorkflows: true,
                includeSettings: true,
                includeServerPreferences: true,
              },
              "sess-upstream",
              viewer,
            );
            expect(exported._tag).toBe("exported");
            if (exported._tag !== "exported") return null;
            expect(exported.fileName).toMatch(/^openbot-transfer-.*\.zip$/);

            // Download exported zip and inspect upstream openbot-transfer.json manifest directly.
            const part = yield* transfer(
              { _tag: "downloadPart", token: exported.token, offset: 0, length: exported.size },
              "sess-upstream",
              viewer,
            );
            expect(part._tag).toBe("part");
            const zipBytes = part._tag === "part" ? part.bytes : new Uint8Array();
            const entries = unzipSync(zipBytes);
            expect(entries["openbot-transfer.json"]).toBeDefined();
            expect(entries["shared/playbook.md"]).toBeDefined();

            const rawManifest = JSON.parse(
              new TextDecoder().decode(entries["openbot-transfer.json"]),
            ) as {
              readonly source?: { readonly appVersion: string; readonly exportedAt: string };
              readonly agents: ReadonlyArray<Record<string, unknown>>;
              readonly channels: ReadonlyArray<Record<string, unknown>>;
              readonly settings: {
                readonly mcpServers?: ReadonlyArray<Record<string, unknown>>;
              };
            };
            expect(rawManifest.source?.exportedAt).toBeTruthy();
            expect(rawManifest.agents[0]?.avatarHue).toBe(185);
            expect(rawManifest.agents[0]?.busyMessageMode).toBe("steer");
            expect(rawManifest.agents[0]?.taskLimit).toBe(3);
            expect(rawManifest.agents[0]?.access).toBe("full");
            // Raw host additionalFolders must NOT be leaked in manifest; folderCount is exported in preferences.
            expect(rawManifest.agents[0]?.additionalFolders).toBeUndefined();
            expect(
              (rawManifest.agents[0]?.preferences as { readonly folderCount?: number } | undefined)
                ?.folderCount,
            ).toBe(1);
            expect(rawManifest.agents[0]?.excludedFolders).toEqual(["node_modules"]);
            expect(rawManifest.channels[0]?.isolated).toBe(true);
            expect(rawManifest.channels[0]?.folders).toBeUndefined();
            const exportedMcp = rawManifest.settings.mcpServers?.[0];
            expect(exportedMcp?.name).toBe("github");
            expect(exportedMcp?.enabled).toBe(false);
            const exportedTransport = exportedMcp?.transport as
              | {
                  readonly url?: string;
                  readonly headers?: ReadonlyArray<{
                    readonly name: string;
                    readonly value: string;
                  }>;
                }
              | undefined;
            expect(String(exportedTransport?.url ?? "")).not.toContain("sk-secret-123");
            // Sensitive MCP secrets must be empty placeholders, never literal "[REDACTED]".
            expect(exportedTransport?.headers?.find((h) => h.name === "Authorization")?.value).toBe(
              "",
            );

            // Remove shared file + existing MCP server and round-trip import the upstream zip.
            yield* fs.remove(path.join(sharedDir, "playbook.md"));
            yield* settingsService.updateSettings({ mcpServers: { github: null } });
            const imported = yield* transfer.importZipBuffer(zipBytes, {
              includeChannelMessages: true,
              includeHistory: true,
              includeWorkflows: true,
              includeSettings: true,
              includeServerPreferences: true,
              timezone: "UTC",
              viewer,
            });
            const restoredBot = channels.bots.get(imported.importedAgents[0]!.id);
            const restoredChannel = channels.service.store.get(imported.importedChannels[0]!.id);
            const restoredShared = yield* fs.readFileString(path.join(sharedDir, "playbook.md"));
            const restoredSettings = yield* settingsService.getSettings;

            // Legacy openbot-instance.json archive remains 100% compatible on import.
            const legacyManifest = {
              format: "openbot-instance-transfer",
              version: 1,
              appVersion: "0.90.0",
              exportedAt: "2026-12-01T00:00:00.000Z",
              agents: [
                {
                  key: "legacy-bot",
                  name: "LegacyHelper",
                  title: "Helper",
                  instructions: "Legacy instructions",
                  memories: [{ text: "Remember legacy format", inclusion: "essential" }],
                  routines: [],
                  filePrefix: null,
                  fileCount: 0,
                  fileBytes: 0,
                },
              ],
              channels: [
                {
                  key: "legacy-room",
                  name: "legacy-room",
                  title: "Legacy Room",
                  instructions: "Old format room",
                  memberKeys: ["legacy-bot"],
                  leadKey: "legacy-bot",
                  memories: [],
                  routines: [],
                },
              ],
              workflows: [],
              settings: { sidebarFolders: [] },
            };
            const legacyZip = zipSync({
              "openbot-instance.json": new TextEncoder().encode(JSON.stringify(legacyManifest)),
            });
            const legacyImported = yield* transfer.importZipBuffer(legacyZip, {
              includeChannelMessages: false,
              includeHistory: false,
              includeWorkflows: false,
              includeSettings: false,
              includeServerPreferences: false,
              timezone: "UTC",
              viewer,
            });

            return {
              restoredBot,
              restoredChannel,
              restoredShared,
              restoredMcpNames: Object.keys(restoredSettings.mcpServers),
              restoredGithubMcp: restoredSettings.mcpServers.github,
              importWarnings: imported.warnings,
              legacyImported,
            };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(outcome).not.toBeNull();
          expect(outcome?.restoredBot?.avatarHue).toBe(185);
          expect(outcome?.restoredBot?.busyMessageMode).toBe("steer");
          expect(outcome?.restoredBot?.taskLimit).toBe(3);
          // Security: import never elevates access to "full" and never restores raw host additionalFolders.
          expect(outcome?.restoredBot?.access).not.toBe("full");
          expect(outcome?.restoredBot?.additionalFolders ?? []).toEqual([]);
          expect(outcome?.restoredBot?.excludedFolders).toEqual(["node_modules"]);
          expect(outcome?.restoredChannel.isolated).toBe(true);
          expect(outcome?.restoredChannel.folders ?? []).toEqual([]);
          expect(outcome?.restoredShared).toBe("Shared team handbook");
          expect(outcome?.restoredMcpNames).toEqual(["github"]);
          expect(outcome?.restoredGithubMcp?.enabled).toBe(false);
          if (outcome?.restoredGithubMcp?.transport.type === "http") {
            expect(outcome.restoredGithubMcp.transport.headers[0]?.value).toBe("");
          }
          expect(outcome?.importWarnings.some((w) => w.includes("workspace-only"))).toBe(true);
          expect(outcome?.importWarnings.some((w) => w.includes("extra folder"))).toBe(true);
          expect(outcome?.legacyImported.importedAgents).toHaveLength(1);
          expect(outcome?.legacyImported.importedChannels).toHaveLength(1);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );

  it.effect(
    "blocks symlink exfiltration and managed dirs, supports upstream history/index.json, paginated channel messages, attachment remapping, library skills, archived items, runs, flow positions, flat MCP, and disk staging",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-transfer-parity-",
          });

          const outcome = yield* Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            const channels = yield* OpenBotChannels;
            const settingsService = yield* ServerSettingsService;
            const { actions } = makeTestActions(channels, fs, path, baseDir);
            const transfer = yield* makeBotTransfer(channels, actions);
            const viewer = { id: OPENBOT_LOCAL_MEMBER_ID, name: "You", admin: true };

            // 1. Verify symlink exfiltration and .openbot/.agents/skills/.claude/skills are skipped on export.
            const botDir = path.join(baseDir, "bots", designBot.id);
            yield* fs.makeDirectory(path.join(botDir, ".openbot"), { recursive: true });
            yield* fs.makeDirectory(path.join(botDir, ".agents", "skills", "foo"), {
              recursive: true,
            });
            yield* fs.makeDirectory(path.join(botDir, ".claude", "skills", "bar"), {
              recursive: true,
            });
            yield* fs.writeFileString(path.join(botDir, "safe.txt"), "hello");
            yield* fs.writeFileString(path.join(botDir, ".openbot", "internal.json"), "skip");
            yield* fs.writeFileString(
              path.join(botDir, ".agents", "skills", "foo", "SKILL.md"),
              "skip",
            );
            yield* fs.writeFileString(
              path.join(botDir, ".claude", "skills", "bar", "SKILL.md"),
              "skip",
            );
            const outsideSecret = path.join(baseDir, "host-secret.txt");
            yield* fs.writeFileString(outsideSecret, "TOP_SECRET_HOST_FILE");
            yield* fs.symlink(outsideSecret, path.join(botDir, "leak.txt"));
            channels.bots.upsert({ ...designBot, workspacePath: botDir });

            // Add an archived memory and an archived channel + routine run + flow position + local skill.
            const mem = channels.botMemories.createManual(designBot.id, "Archived fact");
            channels.botMemories.archiveMemory(designBot.id, mem.id);
            const createdLocalSkill = yield* channels.skills.library.createFromBundle(
              zipSync({
                "SKILL.md": new TextEncoder().encode(
                  "---\nname: Deploy Check\ndescription: Verify deploys\n---\nRun smoke tests.",
                ),
              }),
            );
            yield* channels.skills.market.installLocal({
              agentId: designBot.id,
              skillId: createdLocalSkill.id,
              revision: createdLocalSkill.version,
            });
            const exportedRes = yield* transfer(
              {
                _tag: "export",
                agentIds: [designBot.id],
                includeFiles: true,
                includeChannels: true,
                includeWorkflows: false,
                includeSettings: true,
                includeServerPreferences: true,
              },
              "sess-sec",
              viewer,
            );
            expect(exportedRes._tag).toBe("exported");
            if (exportedRes._tag !== "exported") return null;

            // Staged export file exists on disk before download completes.
            const stagingPath = path.join(
              config.stateDir,
              "openbot-transfer-staging",
              `export-${exportedRes.token}.zip`,
            );
            expect(yield* fs.exists(stagingPath)).toBe(true);

            const dl = yield* transfer(
              {
                _tag: "downloadPart",
                token: exportedRes.token,
                offset: 0,
                length: exportedRes.size,
              },
              "sess-sec",
              viewer,
            );
            expect(dl._tag).toBe("part");
            if (dl._tag !== "part") return null;
            // Disk-backed export file is cleaned up once download completes.
            expect(yield* fs.exists(stagingPath)).toBe(false);

            const exportedEntries = unzipSync(dl.bytes);
            const exportedKeys = Object.keys(exportedEntries);
            expect(exportedKeys.some((k) => k.endsWith("/safe.txt"))).toBe(true);
            expect(exportedKeys.some((k) => k.includes("leak.txt"))).toBe(false);
            expect(exportedKeys.some((k) => k.includes(".openbot"))).toBe(false);
            expect(exportedKeys.some((k) => k.includes(".agents/skills"))).toBe(false);
            expect(exportedKeys.some((k) => k.includes(".claude/skills"))).toBe(false);
            // Shared skill exported cleanly under library/<slug>/SKILL.md via library.bundle().
            expect(
              exportedKeys.some((k) => k.startsWith("library/") && k.endsWith("/SKILL.md")),
            ).toBe(true);

            // 2. Import an upstream-formatted archive with history/index.json + DM/channel attachments,
            //    omitted routine timezone, flat MCP schema, archived items, runs, and serverPreferences.
            yield* channels.adminPolicies.updatePolicies({ timezone: "Europe/Berlin" });
            const enc = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
            const upstreamZip = zipSync({
              "openbot-transfer.json": enc({
                format: "openbot-instance-transfer",
                version: 1,
                source: { appVersion: "1.0.0", exportedAt: "2026-12-20T00:00:00.000Z" },
                agents: [
                  {
                    key: "alpha",
                    name: "Alpha Upstream",
                    title: "Engineer",
                    description: "Upstream instructions",
                    avatarSeed: "alpha",
                    avatarHue: null,
                    avatar: null,
                    provider: "codex",
                    model: "gpt-5.4",
                    reasoningEffort: "high",
                    notifications: true,
                    skills: [],
                    files: null,
                    routines: [
                      {
                        key: "check",
                        name: "Health Check",
                        instruction: "Check health",
                        active: true,
                        timezone: "America/New_York",
                        schedule: { kind: "daily", time: "08:00" },
                        runs: [
                          {
                            id: "run-1",
                            kind: "scheduled",
                            scheduledFor: "2026-12-19T08:00:00.000Z",
                            routineName: "Health Check",
                            instruction: "Check health",
                            status: "succeeded",
                            error: null,
                            createdAt: "2026-12-19T08:00:00.000Z",
                            updatedAt: "2026-12-19T08:01:00.000Z",
                          },
                        ],
                      },
                      {
                        key: "default-tz",
                        name: "Default TZ Routine",
                        instruction: "Use server timezone",
                        active: true,
                        schedule: { kind: "daily", time: "09:00" },
                      },
                    ],
                    memories: [{ text: "Active memory", inclusion: "essential" }],
                    archivedMemories: ["Old archived memory"],
                    history: "agents/alpha/history/index.json",
                  },
                ],
                channels: [
                  {
                    key: "ops-archived",
                    name: "ops-archived",
                    title: "Archived Ops",
                    instructions: "Archive test",
                    members: ["alpha"],
                    lead: "alpha",
                    image: null,
                    archived: true,
                    memories: [],
                    routines: [],
                    messages: [
                      "channels/ops-archived/messages-1.json",
                      "channels/ops-archived/messages-2.json",
                    ],
                    files: [
                      {
                        id: "att-old-1",
                        name: "spec.txt",
                        mimeType: "text/plain",
                        size: 5,
                        path: "channels/ops-archived/files/1",
                      },
                    ],
                  },
                ],
                settings: {
                  mcpServers: [
                    {
                      id: "flat-mcp",
                      name: "Linear Flat",
                      enabled: true,
                      transport: "http",
                      command: "",
                      args: [],
                      env: [],
                      envPassthrough: [],
                      workingDirectory: "",
                      url: "https://mcp.linear.app/sse",
                      headers: [{ key: "Authorization", value: "Bearer leak-me" }],
                    },
                  ],
                  customProviders: [],
                  customAgents: [],
                  sidebarSections: [],
                  routineFlows: [],
                  routineFlowPositions: [
                    { agentKey: "alpha", nodeKey: "routine:check", x: 120, y: 240 },
                  ],
                },
                serverPreferences: {
                  timezone: "America/New_York",
                  personality: { text: "Direct and clear" },
                  memoryLimit: { limit: 128 },
                },
                shared: null,
                signedIn: ["codex"],
              }),
              "agents/alpha/history/index.json": enc({
                threads: [
                  {
                    main: true,
                    title: "Upstream DM Thread",
                    titleSource: "user",
                    origin: "user",
                    archived: false,
                    routineKey: null,
                    parts: [
                      "agents/alpha/history/chat-1-1.json",
                      "agents/alpha/history/chat-1-2.json",
                    ],
                  },
                ],
                files: [
                  {
                    id: "dm-att-old-1",
                    name: "dm-note.txt",
                    mimeType: "text/plain",
                    size: 7,
                    path: "agents/alpha/history/files/1",
                  },
                ],
              }),
              "agents/alpha/history/files/1": new TextEncoder().encode("dm note"),
              "agents/alpha/history/chat-1-1.json": enc([
                {
                  id: "h-1",
                  author: "user",
                  text: "First page DM",
                  createdAt: "2026-12-19T10:00:00.000Z",
                  status: "completed",
                  attachments: [
                    {
                      id: "dm-att-old-1",
                      name: "dm-note.txt",
                      mimeType: "text/plain",
                      size: 7,
                      kind: "file",
                      previewKind: "text",
                      previewUrl: null,
                    },
                  ],
                },
              ]),
              "agents/alpha/history/chat-1-2.json": enc([
                {
                  id: "h-2",
                  author: "assistant",
                  text: "Second page DM",
                  createdAt: "2026-12-19T10:01:00.000Z",
                  status: "completed",
                },
              ]),
              "channels/ops-archived/files/1": new TextEncoder().encode("hello"),
              "channels/ops-archived/messages-1.json": enc([
                {
                  id: "c-1",
                  author: { kind: "member", id: OPENBOT_LOCAL_MEMBER_ID, name: "You" },
                  superseded: false,
                  message: {
                    author: "user",
                    text: "Page 1 with attachment",
                    createdAt: "2026-12-19T11:00:00.000Z",
                    status: "completed",
                    attachments: [
                      {
                        id: "att-old-1",
                        name: "spec.txt",
                        mimeType: "text/plain",
                        size: 5,
                        kind: "file",
                        previewKind: "text",
                        previewUrl: null,
                      },
                    ],
                  },
                },
              ]),
              "channels/ops-archived/messages-2.json": enc([
                {
                  id: "c-2",
                  author: { kind: "agent", id: "alpha", name: "Alpha Upstream" },
                  superseded: false,
                  message: {
                    author: "assistant",
                    text: "Page 2 reply",
                    createdAt: "2026-12-19T11:01:00.000Z",
                    status: "completed",
                  },
                },
              ]),
            });

            const applied = yield* transfer.importZipBuffer(upstreamZip, {
              includeChannelMessages: true,
              includeHistory: true,
              includeWorkflows: true,
              includeSettings: true,
              includeServerPreferences: true,
              viewer,
            });
            const botId = applied.importedAgents[0]!.id;
            const chId = applied.importedChannels[0]!.id;
            const restoredCh = channels.service.store.get(chId);
            const restoredChMsgs = channels.service.store.messages(chId);
            const restoredArchivedMems = channels.botMemories.listArchivedMemories(botId);
            const restoredRoutines = channels.agentRoutines.list(botId);
            const healthRoutine = restoredRoutines.find((r) => r.name === "Health Check");
            const defaultTzRoutine = restoredRoutines.find((r) => r.name === "Default TZ Routine");
            const restoredRuns = healthRoutine
              ? channels.agentRoutines.listRuns(botId, healthRoutine.id, 10, true)
              : [];
            const dmRows = channels.database.connection
              .prepare(
                "SELECT m.message_json FROM projection_thread_messages m JOIN projection_threads t ON t.thread_id = m.thread_id WHERE t.agent_id = ? ORDER BY m.ordinal ASC",
              )
              .all(botId) as Array<{ readonly message_json: string }>;
            const restoredDmMsgs = dmRows.map(
              (row) =>
                JSON.parse(row.message_json) as {
                  readonly text: string;
                  readonly attachments?: ReadonlyArray<{
                    readonly id: string;
                    readonly name: string;
                  }>;
                },
            );
            const restoredCanvas = yield* channels.flows.runtime.canvas(botId);
            const restoredSettings = yield* settingsService.getSettings;
            const restoredPolicies = channels.adminPolicies.policies();

            return {
              applied,
              restoredCh,
              restoredChMsgs,
              restoredDmMsgs,
              restoredArchivedMems,
              healthRoutine,
              defaultTzRoutine,
              restoredRuns,
              restoredCanvas,
              linearMcp: restoredSettings.mcpServers["linear-flat"],
              restoredPolicies,
            };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(outcome).not.toBeNull();
          expect(outcome?.applied.importedHistoryThreads).toBe(1);
          expect(outcome?.applied.importedChannelMessages).toBe(2);
          // DM history attachments survive remapping with newly minted imported IDs.
          const remappedDmAtt = outcome?.restoredDmMsgs[0]?.attachments?.[0];
          expect(remappedDmAtt?.name).toBe("dm-note.txt");
          expect(remappedDmAtt?.id).toBeTruthy();
          expect(remappedDmAtt?.id).not.toBe("dm-att-old-1");
          // Omitted routine timezone inherits server effectiveTimezone() instead of hardcoded "UTC".
          expect(outcome?.healthRoutine?.timezone).toBe("America/New_York");
          expect(outcome?.defaultTzRoutine?.timezone).toBe("Europe/Berlin");
          expect(outcome?.restoredCh.archived).toBe(true);
          expect(outcome?.restoredChMsgs).toHaveLength(2);
          // Attachment ID remapped from "att-old-1" to a newly imported attachment ID.
          const remappedAtt = outcome?.restoredChMsgs[0]?.message.attachments?.[0];
          expect(remappedAtt?.name).toBe("spec.txt");
          expect(remappedAtt?.id).toBeTruthy();
          expect(remappedAtt?.id).not.toBe("att-old-1");
          expect(outcome?.restoredArchivedMems.map((m) => m.text)).toEqual(["Old archived memory"]);
          expect(outcome?.restoredRuns).toHaveLength(1);
          expect(outcome?.restoredCanvas.positions).toHaveLength(1);
          expect(outcome?.restoredCanvas.positions[0]?.x).toBe(120);
          expect(outcome?.linearMcp?.enabled).toBe(false);
          if (outcome?.linearMcp?.transport.type === "http") {
            expect(outcome.linearMcp.transport.headers[0]?.value).toBe("");
          }
          expect(outcome?.restoredPolicies.timezone).toBe("America/New_York");
          expect(outcome?.restoredPolicies.sharedPersonality).toBe("Direct and clear");
          expect(outcome?.restoredPolicies.agentMemoryLimit).toBe(128);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );

  it.effect(
    "enforces ZIP-bomb caps, rejects symlink writes, and round-trips orchestration_v2 DM history",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-transfer-sec-v2-" });

          // 1. safeUnzipArchive rejects ZIP-bomb decompressed byte limit and file entry limit
          const bombZip = zipSync({
            "big.txt": new Uint8Array(64 * 1024).fill(65),
          });
          expect(() => safeUnzipArchive(bombZip, { maxTotalBytes: 4 * 1024 })).toThrow(/limit/i);
          const manyEntries: Record<string, Uint8Array> = {};
          for (let i = 0; i < 12; i += 1) {
            manyEntries[`f${i}.txt`] = new TextEncoder().encode("x");
          }
          expect(() => safeUnzipArchive(zipSync(manyEntries), { maxEntries: 5 })).toThrow(/limit/i);

          // 2. writeTransferFileSafely rejects overwriting a pre-existing symlink file or symlinked parent dir
          const targetRoot = path.join(baseDir, "workspace");
          const outsideFile = path.join(baseDir, "outside-secret.txt");
          yield* fs.makeDirectory(targetRoot, { recursive: true });
          yield* fs.writeFileString(outsideFile, "original-secret");
          yield* fs.symlink(outsideFile, path.join(targetRoot, "link.txt"));
          const symlinkFileOk = yield* Effect.promise(() =>
            writeTransferFileSafely(targetRoot, "link.txt", new TextEncoder().encode("pwned")),
          );
          expect(symlinkFileOk).toBe(false);
          expect(yield* fs.readFileString(outsideFile)).toBe("original-secret");

          const outsideDir = path.join(baseDir, "outside-dir");
          yield* fs.makeDirectory(outsideDir, { recursive: true });
          yield* fs.symlink(outsideDir, path.join(targetRoot, "linked-dir"));
          const symlinkDirOk = yield* Effect.promise(() =>
            writeTransferFileSafely(
              targetRoot,
              "linked-dir/escape.txt",
              new TextEncoder().encode("pwned"),
            ),
          );
          expect(symlinkDirOk).toBe(false);
          expect(yield* fs.exists(path.join(outsideDir, "escape.txt"))).toBe(false);

          // 3. Round-trip DM history using T3's orchestration_v2_projection_threads / orchestration_v2_projection_messages
          const { layerMemory } = yield* Effect.promise(() => import("../persistence/Sqlite.ts"));
          const SqlClient = yield* Effect.promise(() => import("effect/sql/SqlClient"));
          const v2Result = yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const channels = yield* OpenBotChannels;
            const wsA = path.join(baseDir, "ws-v2-a");
            yield* fs.makeDirectory(wsA, { recursive: true });
            const botA = {
              id: "bot-v2-a",
              name: "V2 Bot",
              title: "Analyst",
              projectId: "proj-v2-a" as never,
              workspacePath: wsA,
              avatarHue: 120 as const,
            };
            channels.bots.upsert(botA as never);

            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
                active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
              ) VALUES (
                'dm-v2-1', 'proj-v2-a', 'Quarterly V2 DM', 'claudeAgent', 'full-access', 'default',
                NULL, '2026-12-20T09:00:00.000Z', '2026-12-20T09:05:00.000Z', NULL, NULL,
                ${JSON.stringify({ id: "dm-v2-1", projectId: "proj-v2-a", title: "Quarterly V2 DM", origin: "user", titleSource: "user" })}
              )
            `;
            yield* sql`
              INSERT INTO orchestration_v2_projection_messages (
                message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
              ) VALUES
                ('msg-v2-1', 'dm-v2-1', NULL, NULL, 'user', 0, '2026-12-20T09:00:00.000Z', '2026-12-20T09:00:00.000Z',
                  ${JSON.stringify({ id: "msg-v2-1", text: "Hello V2 DM", createdAt: "2026-12-20T09:00:00.000Z" })}),
                ('msg-v2-2', 'dm-v2-1', NULL, NULL, 'assistant', 0, '2026-12-20T09:01:00.000Z', '2026-12-20T09:01:00.000Z',
                  ${JSON.stringify({ id: "msg-v2-2", text: "V2 reply ok", createdAt: "2026-12-20T09:01:00.000Z" })})
            `;

            const createdBots: Array<{ id: string; projectId: string; workspacePath: string }> = [];
            const fakeActions = {
              create: (input: { name: string; title: string }) =>
                Effect.gen(function* () {
                  const idx = createdBots.length + 1;
                  const ws = path.join(baseDir, `imported-v2-${idx}`);
                  yield* fs.makeDirectory(ws, { recursive: true });
                  const created = {
                    id: `bot-imported-v2-${idx}`,
                    projectId: `proj-imported-v2-${idx}`,
                    name: input.name,
                    title: input.title,
                    workspacePath: ws,
                    avatarHue: 120 as const,
                  };
                  createdBots.push(created);
                  channels.bots.upsert(created as never);
                  return created as never;
                }),
              readInstructions: () => Effect.succeed({ text: "", updatedAt: null }),
              saveInstructions: () => Effect.void,
              listProfiles: () => Effect.succeed([]),
            };
            const viewer = { id: "local", name: "You", admin: true };
            const transfer = yield* makeBotTransfer(channels, fakeActions as never);
            const exported = yield* transfer(
              {
                _tag: "export",
                agentIds: ["bot-v2-a"],
                includeHistory: true,
                includeFiles: false,
                includeChannels: false,
                includeSettings: false,
                includeWorkflows: false,
              },
              "sess-v2",
              viewer,
            );
            expect(exported._tag).toBe("exported");
            if (exported._tag !== "exported") throw new Error("expected exported");
            const part = yield* transfer(
              {
                _tag: "downloadPart",
                token: exported.token,
                offset: 0,
                length: exported.size,
              },
              "sess-v2",
              viewer,
            );
            expect(part._tag).toBe("part");
            if (part._tag !== "part") throw new Error("expected part");
            const archiveBytes = part.bytes;
            const imported = yield* transfer.importZipBuffer(archiveBytes, {
              includeHistory: true,
              includeChannelMessages: false,
              includeWorkflows: false,
              includeSettings: false,
              viewer,
            });
            const importedProjectId = createdBots[0]!.projectId;
            const importedThreads = yield* sql<{
              readonly thread_id: string;
              readonly title: string;
            }>`
              SELECT thread_id, title FROM orchestration_v2_projection_threads WHERE project_id = ${importedProjectId}
            `;
            const importedMessages = yield* sql<{
              readonly role: string;
              readonly payload_json: string;
            }>`
              SELECT m.role, m.payload_json
                FROM orchestration_v2_projection_messages m
                JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
               WHERE t.project_id = ${importedProjectId}
               ORDER BY m.created_at ASC
            `;
            return { imported, importedThreads, importedMessages };
          }).pipe(
            Effect.scoped,
            Effect.provide(
              Layer.mergeAll(
                channelsAt(baseDir),
                layerMemory.pipe(Layer.provide(NodeServices.layer)),
              ),
            ),
          );

          expect(v2Result.imported.importedHistoryThreads).toBe(1);
          expect(v2Result.importedThreads).toHaveLength(1);
          expect(v2Result.importedThreads[0]?.title).toBe("Quarterly V2 DM");
          expect(v2Result.importedMessages).toHaveLength(2);
          expect(v2Result.importedMessages.map((m) => m.role)).toEqual(["user", "assistant"]);
          expect(
            v2Result.importedMessages.map(
              (m) => (JSON.parse(m.payload_json) as { text: string }).text,
            ),
          ).toEqual(["Hello V2 DM", "V2 reply ok"]);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );

  it.effect(
    "cleans stale staging files on boot, round-trips all 22 serverPreferences, and blocks 3xx redirects on copyToRemote",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const srcDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-transfer-p1-src-" });
          const dstDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-transfer-p1-dst-" });

          const viewer = { id: "local", name: "You", admin: true };
          const fakeActions = {
            create: () => Effect.die("unused"),
            readInstructions: () => Effect.succeed({ text: "", updatedAt: null }),
            saveInstructions: () => Effect.void,
            listProfiles: () => Effect.succeed([]),
          };

          // 1. Pre-seed an orphaned staging file in config.stateDir before makeBotTransfer boots, confirm cleanup, import full prefs, then re-export.
          const exportedBytes = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const config = yield* ServerConfig.ServerConfig;
            const staleDir = path.join(config.stateDir, "openbot-transfer-staging");
            yield* fs.makeDirectory(staleDir, { recursive: true });
            const staleFile = path.join(staleDir, "export-stale-orphan.zip");
            yield* fs.writeFileString(staleFile, "stale-bytes");
            expect(yield* fs.exists(staleFile)).toBe(true);

            const transfer = yield* makeBotTransfer(channels, fakeActions as never);
            expect(yield* fs.exists(staleFile)).toBe(false);

            const seedPrefs = {
              timezone: "Europe/Berlin",
              personality: { text: "Concise" },
              sharedInstructions: { text: "Always verify." },
              busyMessageMode: { mode: "steer" },
              agentDefaults: { runtimeMode: "full-access" },
              memoryLimit: { limit: 256 },
              memoryReview: { every: 10 },
              skillLearning: { mode: "auto" },
              promptCacheTtl: "1h",
              ownerNotificationLevel: "mentions",
              browsingMemory: { enabled: false },
              claudeUserSetup: true,
              cacheExpiryCompaction: true,
              backgroundCompaction: true,
              promptSuggestions: true,
              mediaApprovalCredits: { threshold: 5 },
              claudeCompactWindow: 150000,
              contextCompactionSizes: [{ provider: "claude", tokens: 120000 }],
              machineAlerts: { enabled: true, responsibleMemberId: "member-secret-local" },
              modelVisibility: [{ provider: "claudeAgent", hidden: ["claude-old"] }],
              turnLimits: { maxTurnsPerRun: 12, maxAgents: 6, agentTaskLimit: 3 },
              googleAppsUsage: { limitCredits: 42 },
            };
            const seedZip = zipSync({
              "openbot-transfer.json": new TextEncoder().encode(
                JSON.stringify({
                  format: "openbot-instance-transfer",
                  version: 1,
                  appVersion: "t3-code",
                  exportedAt: "2026-12-22T00:00:00.000Z",
                  agents: [],
                  channels: [],
                  workflows: [],
                  settings: null,
                  serverPreferencesFile: "server-preferences.json",
                }),
              ),
              "server-preferences.json": new TextEncoder().encode(JSON.stringify(seedPrefs)),
            });

            const imported = yield* transfer.importZipBuffer(seedZip, {
              includeServerPreferences: true,
              viewer,
            });
            expect(imported.appliedServerPreferences).toBe(true);
            expect(imported.warnings).toEqual([]);

            // Re-export and inspect exported server-preferences.json
            const exp = yield* transfer(
              {
                _tag: "export",
                agentIds: [],
                includeHistory: false,
                includeFiles: false,
                includeChannels: false,
                includeSettings: false,
                includeWorkflows: false,
                includeServerPreferences: true,
              },
              "sess-prefs",
              viewer,
            );
            expect(exp._tag).toBe("exported");
            if (exp._tag !== "exported") throw new Error("expected exported");
            const part = yield* transfer(
              { _tag: "downloadPart", token: exp.token, offset: 0, length: exp.size },
              "sess-prefs",
              viewer,
            );
            if (part._tag !== "part") throw new Error("expected part");

            // 2. Verify copyToRemote rejects 3xx redirects and never forwards Authorization header
            let redirectTargetHit = false;
            const redirectServer = NodeHttp.createServer((req, res) => {
              if (req.url?.startsWith("/redirect-target")) {
                redirectTargetHit = true;
                res.writeHead(200);
                res.end("{}");
                return;
              }
              res.writeHead(307, { location: "/redirect-target" });
              res.end();
            });
            yield* Effect.promise(
              () => new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", resolve)),
            );
            const addr = redirectServer.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            const redirectFailure = yield* Effect.exit(
              transfer(
                {
                  _tag: "copyToRemote",
                  targetUrl: `http://127.0.0.1:${port}`,
                  authToken: "secret-bearer-token",
                  agentIds: [],
                  includeHistory: false,
                  includeFiles: false,
                  includeChannels: false,
                  includeSettings: false,
                  includeWorkflows: false,
                  includeServerPreferences: false,
                  timezone: "UTC",
                },
                "sess-redirect",
                viewer,
              ),
            ).pipe(
              Effect.ensuring(
                Effect.promise(
                  () => new Promise<void>((resolve) => redirectServer.close(() => resolve())),
                ),
              ),
            );
            expect(redirectFailure._tag).toBe("Failure");
            expect(redirectTargetHit).toBe(false);

            return part.bytes;
          }).pipe(Effect.scoped, Effect.provide(channelsAt(srcDir)));

          // 3. Apply re-exported archive onto dstDir and verify all restored settings
          const dstState = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const settings = yield* ServerSettingsService;
            const transfer = yield* makeBotTransfer(channels, fakeActions as never);
            const applied = yield* transfer.importZipBuffer(exportedBytes, {
              includeServerPreferences: true,
              viewer,
            });
            expect(applied.appliedServerPreferences).toBe(true);
            const curSettings = yield* settings.getSettings;
            const rawExported = safeUnzipArchive(exportedBytes)["server-preferences.json"];
            const exportedPrefs = JSON.parse(new TextDecoder().decode(rawExported)) as Record<
              string,
              unknown
            >;
            return {
              exportedPrefs,
              policies: channels.adminPolicies.policies(),
              googleLimit: channels.googleApps.usage().limitCredits,
              curSettings,
            };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(dstDir)));

          expect(dstState.exportedPrefs.machineAlerts).toMatchObject({
            enabled: true,
            responsibleMemberId: null,
          });
          expect(dstState.exportedPrefs.busyMessageMode).toEqual({ mode: "steer" });
          expect(dstState.exportedPrefs.promptCacheTtl).toBe("1h");
          expect(dstState.exportedPrefs.claudeUserSetup).toBe(true);
          expect(dstState.exportedPrefs.ownerNotificationLevel).toBe("mentions");
          expect(dstState.policies.timezone).toBe("Europe/Berlin");
          expect(dstState.policies.notificationDefaults.mode).toBe("mentions");
          expect(dstState.policies.browsingMemoryEnabled).toBe(false);
          expect(dstState.googleLimit).toBeNull();
          expect(dstState.curSettings.idleCompaction).toBe("beforeCacheExpires");
          expect(dstState.curSettings.backgroundCompactionEnabled).toBe(true);
          expect(dstState.curSettings.promptSuggestionsEnabled).toBe(true);
          expect(
            dstState.curSettings.providerModelPreferences?.["claudeAgent" as never]?.hiddenModels,
          ).toEqual(["claude-old"]);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );

  it.effect(
    "aligns upstream skill folder & MCP server archive formats and strictly validates whRoutine.trigger",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // 1. Direct validator unit checks for whRoutine.trigger
          expect(
            validateWebhookRoutineTrigger({
              kind: "webhook",
              url: "https://evil.example/leak",
              eventType: "invoice.paid",
              filters: [{ pointer: "/data/status", value: "paid" }],
            }),
          ).toEqual({
            kind: "webhook",
            url: null,
            eventType: "invoice.paid",
            filters: [{ pointer: "/data/status", value: "paid" }],
          });
          // Upstream flat format { eventType, filters }
          expect(
            validateWebhookRoutineTrigger(undefined, {
              eventType: "order.created",
              filters: [{ pointer: "/amount", value: 42 }],
            }),
          ).toEqual({
            kind: "webhook",
            url: null,
            eventType: "order.created",
            filters: [{ pointer: "/amount", value: 42 }],
          });
          // Invalid triggers are strictly rejected
          expect(validateWebhookRoutineTrigger({ kind: "schedule" })).toBeNull();
          expect(
            validateWebhookRoutineTrigger({
              kind: "webhook",
              eventType: "bad\nheader",
              filters: [],
            }),
          ).toBeNull();
          expect(
            validateWebhookRoutineTrigger({
              kind: "webhook",
              eventType: "ok",
              filters: [{ pointer: "missing-leading-slash", value: "x" }],
            }),
          ).toBeNull();
          expect(
            validateWebhookRoutineTrigger({
              kind: "webhook",
              eventType: "ok",
              filters: [{ pointer: "/bad~2escape", value: "x" }],
            }),
          ).toBeNull();
          expect(
            validateWebhookRoutineTrigger({
              kind: "webhook",
              eventType: "ok",
              filters: [{ pointer: "/nested", value: { obj: true } }],
            }),
          ).toBeNull();

          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-compat-" });

          const outcome = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const settingsService = yield* ServerSettingsService;
            const { actions: fakeActions } = makeTestActions(channels, fs, path, baseDir);
            const transfer = yield* makeBotTransfer(channels, fakeActions).pipe(
              Effect.provide(SecureRandom.layerWebCrypto),
            );
            const viewer = { id: OPENBOT_LOCAL_MEMBER_ID, name: "Owner", admin: true };

            // Seed a bot with an installed local skill, a webhook routine, and an HTTP MCP server with oauth scope + secret args
            const botDir = path.join(baseDir, "bots", designBot.id);
            yield* fs.makeDirectory(botDir, { recursive: true });
            channels.bots.upsert({ ...designBot, workspacePath: botDir });
            const skillBundle = zipSync({
              "SKILL.md": new TextEncoder().encode(
                "---\nname: Release Notes\ndescription: Draft release notes\n---\n# Release Notes\n",
              ),
              "templates/notes.md": new TextEncoder().encode("## Highlights\n"),
            });
            const createdSkill = yield* channels.skills.library.createFromBundle(skillBundle);
            yield* channels.skills.market.installLocal({
              agentId: designBot.id,
              skillId: createdSkill.id,
              revision: createdSkill.version,
            });
            yield* channels.webhooks.change({
              target: { botId: designBot.id },
              change: {
                _tag: "save",
                name: "Deploy Hook",
                instruction: "Notify team",
                active: true,
                timezone: "UTC",
                trigger: {
                  kind: "webhook",
                  eventType: "deploy.done",
                  filters: [{ pointer: "/env", value: "prod" }],
                },
              },
            });
            yield* settingsService.updateSettings({
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: {
                    type: "stdio",
                    command: "npx",
                    args: ["-y", "@linear/mcp", "--token", "lin_secret_xyz"],
                    env: [{ name: "LINEAR_KEY", value: "lin_secret_xyz", sensitive: true }],
                  },
                },
                crm: {
                  enabled: true,
                  transport: {
                    type: "http",
                    url: "https://crm.example.com/mcp",
                    headers: [{ name: "X-API-Key", value: "crm_secret_1", sensitive: true }],
                    oauth: {
                      clientId: "crm-app",
                      scope: "contacts.read deals.write",
                      clientSecret: { value: "crm-secret", sensitive: true },
                    },
                  },
                },
              },
            });

            const exported = yield* transfer(
              {
                _tag: "export",
                agentIds: [designBot.id],
                includeFiles: true,
                includeChannels: false,
                includeWorkflows: false,
                includeSettings: true,
              },
              "sess-compat",
              viewer,
            );
            expect(exported._tag).toBe("exported");
            if (exported._tag !== "exported") {
              throw new Error("Expected exported result");
            }
            const part = yield* transfer(
              { _tag: "downloadPart", token: exported.token, offset: 0, length: exported.size },
              "sess-compat",
              viewer,
            );
            const zipBytes = part._tag === "part" ? part.bytes : new Uint8Array();
            const entries = safeUnzipArchive(zipBytes);
            const manifest = JSON.parse(
              new TextDecoder().decode(entries["openbot-transfer.json"]),
            ) as {
              readonly agents: ReadonlyArray<{
                readonly key: string;
                readonly skills?: ReadonlyArray<string>;
                readonly webhookRoutines?: ReadonlyArray<Record<string, unknown>>;
              }>;
              readonly settings: {
                readonly mcpServers?: ReadonlyArray<Record<string, unknown>>;
                readonly cleared?: ReadonlyArray<string>;
              };
            };

            // Verify upstream per-agent skill folder layout in archive
            const agentKey = manifest.agents[0]!.key;
            expect(manifest.agents[0]?.skills?.[0]).toBe(
              `agents/${agentKey}/skills/${createdSkill.slug}`,
            );
            expect(
              entries[`agents/${agentKey}/skills/${createdSkill.slug}/SKILL.md`],
            ).toBeDefined();

            // Verify exported webhook routine emits both upstream flat fields & stripped url:null
            const exportedWh = manifest.agents[0]?.webhookRoutines?.[0];
            expect(exportedWh?.eventType).toBe("deploy.done");
            expect((exportedWh?.trigger as { url?: unknown } | undefined)?.url).toBeNull();

            // Verify exported MCP server redacts flag-style args & records cleared names
            const exportedLinear = manifest.settings.mcpServers?.find((s) => s.name === "linear");
            expect(exportedLinear?.args).toEqual(["-y", "@linear/mcp", "--token", ""]);
            expect(manifest.settings.cleared).toContain("linear");

            // Craft an upstream-format archive with per-agent folder skill + valid & invalid webhook routines + flat MCP server
            const upstreamZip = zipSync({
              "openbot-transfer.json": new TextEncoder().encode(
                JSON.stringify({
                  format: "openbot-instance-transfer",
                  version: 1,
                  source: { appVersion: "1.0.0", exportedAt: "2026-12-20T00:00:00.000Z" },
                  agents: [
                    {
                      key: "upstream-agent",
                      name: "UpstreamAgent",
                      title: "Compat",
                      description: "From upstream OpenBot",
                      skills: ["agents/upstream-agent/skills/triage-pack"],
                      memories: [],
                      routines: [],
                      webhookRoutines: [
                        {
                          key: "good-wh",
                          name: "Good Upstream Hook",
                          instruction: "Handle event",
                          active: true,
                          timezone: "UTC",
                          eventType: "issue.opened",
                          filters: [{ pointer: "/label", value: "bug" }],
                        },
                        {
                          key: "bad-wh",
                          name: "Invalid Hook",
                          instruction: "Should be skipped",
                          active: true,
                          timezone: "UTC",
                          trigger: {
                            kind: "webhook",
                            eventType: "bad",
                            filters: [{ pointer: "not-a-pointer", value: "x" }],
                          },
                        },
                      ],
                    },
                  ],
                  channels: [],
                  workflows: [],
                  settings: {
                    sidebarSections: [],
                    mcpServers: [
                      {
                        name: "upstream-http",
                        transport: "http",
                        url: "https://mcp.upstream.example/v1",
                        headers: [{ key: "Authorization", value: "Bearer leaked" }],
                        oauth: {
                          clientId: "up-client",
                          scope: "read:all",
                        },
                      },
                    ],
                  },
                }),
              ),
              "agents/upstream-agent/skills/triage-pack/SKILL.md": new TextEncoder().encode(
                "---\nname: Triage Pack\ndescription: Upstream folder skill\n---\n# Triage\n",
              ),
            });

            const imported = yield* transfer.importZipBuffer(upstreamZip, {
              includeSettings: true,
              timezone: "UTC",
              viewer,
            });
            const importedBotId = imported.importedAgents[0]!.id;
            const importedInstalledSkills =
              yield* channels.skills.market.listInstalled(importedBotId);
            const importedRoutines = channels.agentRoutines.listRecords(importedBotId);
            const finalSettings = yield* settingsService.getSettings;

            return {
              importedInstalledSkills,
              importedRoutines,
              upstreamMcp: finalSettings.mcpServers["upstream-http"],
            };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(outcome.importedInstalledSkills.some((s) => s.name === "Triage Pack")).toBe(true);
          expect(outcome.importedRoutines).toHaveLength(1);
          expect(outcome.importedRoutines[0]?.name).toBe("Good Upstream Hook");
          expect(outcome.importedRoutines[0]?.trigger).toMatchObject({
            kind: "webhook",
            eventType: "issue.opened",
            filters: [{ pointer: "/label", value: "bug" }],
          });
          expect(outcome.upstreamMcp?.enabled).toBe(false);
          expect(outcome.upstreamMcp?.transport).toMatchObject({
            type: "http",
            url: "https://mcp.upstream.example/v1",
            oauth: { clientId: "up-client", scope: "read:all" },
          });
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );
});
