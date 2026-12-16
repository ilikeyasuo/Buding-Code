import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OPENBOT_LOCAL_MEMBER_ID, OpenBotBotError } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeBotTransfer } from "./BotTransfer.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot } from "./OpenBotChannels.testkit.ts";

describe("OpenBot Full Instance Transfer", () => {
  it.effect(
    "exports a full instance ZIP (bots, files, memories, routines, channels) and restores it cleanly with session isolation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-transfer-" });

          const outcome = yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            const instructionsByBot = new Map<string, string>();
            let nextBotSeq = 1;

            const fakeActions = {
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
            };

            const transfer = yield* makeBotTransfer(channels, fakeActions).pipe(
              Effect.provide(SecureRandom.layerWebCrypto),
            );

            // Seed a bot with workspace file, instructions, memory, routine, and channel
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
                includeWorkflows: true,
                includeSettings: true,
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

            const applied = yield* transfer(
              {
                _tag: "apply",
                token: preview.token,
                agentKeys: preview.agents.map((a) => a.key),
                channelKeys: preview.channels.map((c) => c.key),
                includeWorkflows: true,
                includeSettings: true,
                timezone: "UTC",
              },
              "session-b",
              viewer,
            );
            expect(applied._tag).toBe("applied");
            if (applied._tag !== "applied") return null;
            expect(applied.importedAgents).toHaveLength(1);
            expect(applied.importedChannels).toHaveLength(1);

            const newBotId = applied.importedAgents[0]!.id;
            const restoredFile = yield* fs.readFileString(
              path.join(baseDir, "bots", newBotId, "notes", "spec.txt"),
            );
            const restoredInstructions = instructionsByBot.get(newBotId);
            const restoredMemories = channels.botMemories.list(newBotId);
            const restoredRoutines = channels.agentRoutines.list(newBotId);

            return {
              restoredFile,
              restoredInstructions,
              restoredMemoriesCount: restoredMemories.length,
              restoredRoutinesCount: restoredRoutines.length,
            };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(outcome).not.toBeNull();
          expect(outcome?.restoredFile).toBe("Design spec v1");
          expect(outcome?.restoredInstructions).toBe("Always respond with structured bullets.");
          expect(outcome?.restoredMemoriesCount).toBe(1);
          expect(outcome?.restoredRoutinesCount).toBe(1);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
