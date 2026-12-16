import {
  OPENBOT_LOCAL_MEMBER_ID,
  OPENBOT_TRANSFER_PART_BYTES,
  OpenBotBotError,
  type OpenBotBotCreateInput,
  type OpenBotInstructionsSaveInput,
  type OpenBotTransferAction,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
  type OpenBotTransferResult,
} from "@t3tools/contracts";
import { type RoutineSchedule, unzipSync, zipSync } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const MANIFEST_NAME = "openbot-instance.json";
const FORMAT_NAME = "openbot-instance-transfer";
const FORMAT_VERSION = 1;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_PER_AGENT = 500;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", ".t3"]);

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface ManifestMemory {
  readonly text: string;
  readonly inclusion: "essential" | "searchable";
}

interface ManifestRoutine {
  readonly name: string;
  readonly instruction: string;
  readonly active: boolean;
  readonly timezone: string;
  readonly schedule: RoutineSchedule;
}

interface ManifestAgent {
  readonly key: string;
  readonly name: string;
  readonly title: string;
  readonly instructions: string;
  readonly memories: ReadonlyArray<ManifestMemory>;
  readonly routines: ReadonlyArray<ManifestRoutine>;
  readonly filePrefix: string | null;
  readonly fileCount: number;
  readonly fileBytes: number;
}

interface ManifestChannel {
  readonly key: string;
  readonly name: string;
  readonly title: string;
  readonly instructions: string;
  readonly memberKeys: ReadonlyArray<string>;
  readonly leadKey: string | null;
  readonly memories: ReadonlyArray<string>;
  readonly routines: ReadonlyArray<ManifestRoutine>;
}

interface ManifestWorkflow {
  readonly title: string;
  readonly graph: unknown;
}

interface InstanceManifest {
  readonly format: typeof FORMAT_NAME;
  readonly version: typeof FORMAT_VERSION;
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly agents: ReadonlyArray<ManifestAgent>;
  readonly channels: ReadonlyArray<ManifestChannel>;
  readonly workflows: ReadonlyArray<ManifestWorkflow>;
  readonly settings: {
    readonly sidebarFolders: ReadonlyArray<{
      readonly name: string;
      readonly agentKeys: ReadonlyArray<string>;
      readonly channelKeys: ReadonlyArray<string>;
    }>;
  } | null;
}

interface PendingExport {
  readonly owner: string;
  readonly bytes: Uint8Array;
}

interface PendingUpload {
  readonly owner: string;
  readonly size: number;
  readonly chunks: Uint8Array[];
  received: number;
}

interface PendingPreview {
  readonly owner: string;
  readonly manifest: InstanceManifest;
  readonly files: Record<string, Uint8Array>;
}

export interface BotTransferActions {
  readonly create: (
    input: OpenBotBotCreateInput,
  ) => Effect.Effect<
    { readonly id: string; readonly name: string; readonly workspacePath: string },
    OpenBotBotError
  >;
  readonly readInstructions: (
    botId: string,
  ) => Effect.Effect<{ readonly text: string }, OpenBotBotError>;
  readonly saveInstructions: (
    input: OpenBotInstructionsSaveInput,
  ) => Effect.Effect<unknown, OpenBotBotError>;
}

const failed = (message: string) => new OpenBotBotError({ reason: "failed", message });

const slugKey = (name: string, used: Set<string>): string => {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 48) || "item";
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 42)}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
};

const isSafeRelPath = (rel: string): boolean => {
  if (!rel || rel.startsWith("/") || rel.includes("\\") || rel.includes("\0")) return false;
  const parts = rel.split("/");
  return parts.every((p) => p.length > 0 && p !== "." && p !== "..");
};

const shouldSkipName = (name: string): boolean => {
  if (SKIP_DIRS.has(name)) return true;
  if (name.startsWith(".env")) return true;
  return false;
};

export const makeBotTransfer = Effect.fn("OpenBot.makeBotTransfer")(function* (
  channels: OpenBotChannels["Service"],
  actions: BotTransferActions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const lock = Semaphore.makeUnsafe(1);

  const exportsByToken = new Map<string, PendingExport>();
  const uploadsById = new Map<string, PendingUpload>();
  const previewsByToken = new Map<string, PendingPreview>();

  const walkWorkspace = Effect.fn("OpenBot.transferWalk")(function* (rootDir: string) {
    const collected: Array<{ rel: string; bytes: Uint8Array }> = [];
    let totalBytes = 0;

    const visit = Effect.fn("OpenBot.transferVisit")(function* (
      dir: string,
      relPrefix: string,
    ): Effect.fn.Return<void> {
      if (collected.length >= MAX_FILES_PER_AGENT) return;
      const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [] as string[]));
      for (const entry of entries) {
        if (collected.length >= MAX_FILES_PER_AGENT) break;
        if (shouldSkipName(entry)) continue;
        const full = path.join(dir, entry);
        const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
        const info = yield* fs.stat(full).pipe(Effect.orElseSucceed(() => null));
        if (!info) continue;
        if (info.type === "Directory") {
          yield* visit(full, rel);
        } else if (info.type === "File") {
          const size = Number(info.size);
          if (size <= MAX_SINGLE_FILE_BYTES && totalBytes + size <= MAX_ARCHIVE_BYTES / 2) {
            const bytes = yield* fs.readFile(full).pipe(Effect.orElseSucceed(() => null));
            if (bytes) {
              collected.push({ rel, bytes });
              totalBytes += bytes.byteLength;
            }
          }
        }
      }
    });

    if (yield* fs.exists(rootDir).pipe(Effect.orElseSucceed(() => false))) {
      yield* visit(rootDir, "");
    }
    return { files: collected, totalBytes };
  });

  const handle = Effect.fn("OpenBot.transfer")(function* (
    input: OpenBotTransferAction,
    owner: string,
    viewer: { readonly id: string; readonly name: string; readonly admin: boolean },
  ): Effect.fn.Return<OpenBotTransferResult, OpenBotBotError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "summary": {
            const activeBots = channels.bots.all();
            const agents: OpenBotTransferAgentSummary[] = [];
            for (const bot of activeBots) {
              const botDir = bot.workspacePath || path.join(config.stateDir, "bots", bot.id);
              const { files, totalBytes } = yield* walkWorkspace(botDir);
              agents.push({
                id: bot.id,
                name: bot.name,
                title: bot.title,
                routineCount: channels.agentRoutines.list(bot.id).length,
                memoryCount: channels.botMemories.list(bot.id).length,
                fileCount: files.length,
                fileBytes: totalBytes,
              });
            }
            const channelCount = channels.service.store
              .list(viewer.id || OPENBOT_LOCAL_MEMBER_ID)
              .filter((c) => !c.archived).length;
            const workflows = yield* channels.workflows.runtime
              .list()
              .pipe(Effect.orElseSucceed(() => []));
            return {
              _tag: "summary" as const,
              agents,
              channelCount,
              workflowCount: workflows.length,
            };
          }

          case "export": {
            const warnings: string[] = [];
            const selectedSet = new Set(input.agentIds);
            const allBots = channels.bots.all();
            const chosenBots =
              selectedSet.size > 0 ? allBots.filter((b) => selectedSet.has(b.id)) : allBots;

            const usedAgentKeys = new Set<string>();
            const agentKeyById = new Map<string, string>();
            const archiveEntries: Record<string, Uint8Array> = {};
            const manifestAgents: ManifestAgent[] = [];

            for (const bot of chosenBots) {
              const key = slugKey(bot.name, usedAgentKeys);
              agentKeyById.set(bot.id, key);
              const instructions = yield* actions.readInstructions(bot.id).pipe(
                Effect.map((r) => r.text),
                Effect.orElseSucceed(() => ""),
              );
              const memories: ManifestMemory[] = channels.botMemories
                .listWithSelection(bot.id)
                .map((m) => ({
                  text: m.text,
                  inclusion: m.inclusion,
                }));
              const routines: ManifestRoutine[] = channels.agentRoutines.list(bot.id).map((r) => ({
                name: r.name,
                instruction: r.instruction,
                active: r.active,
                timezone: r.timezone,
                schedule: r.trigger.schedule,
              }));

              let fileCount = 0;
              let fileBytes = 0;
              let filePrefix: string | null = null;
              if (input.includeFiles) {
                const botDir = bot.workspacePath || path.join(config.stateDir, "bots", bot.id);
                const walked = yield* walkWorkspace(botDir);
                if (walked.files.length > 0) {
                  filePrefix = `agents/${key}/files`;
                  for (const file of walked.files) {
                    archiveEntries[`${filePrefix}/${file.rel}`] = file.bytes;
                    fileCount += 1;
                    fileBytes += file.bytes.byteLength;
                  }
                }
              }

              manifestAgents.push({
                key,
                name: bot.name,
                title: bot.title,
                instructions,
                memories,
                routines,
                filePrefix,
                fileCount,
                fileBytes,
              });
            }

            const usedChannelKeys = new Set<string>();
            const channelKeyById = new Map<string, string>();
            const manifestChannels: ManifestChannel[] = [];
            if (input.includeChannels) {
              for (const summary of channels.service.store.list(
                viewer.id || OPENBOT_LOCAL_MEMBER_ID,
              )) {
                if (summary.archived) continue;
                const channel = channels.service.store.get(summary.id);
                const memberKeys = channel.members
                  .map((m) => agentKeyById.get(m.agentId))
                  .filter((k): k is string => k !== undefined);
                if (memberKeys.length === 0) continue;
                const key = slugKey(channel.name, usedChannelKeys);
                channelKeyById.set(channel.id, key);
                const leadKey = channel.leadAgentId
                  ? (agentKeyById.get(channel.leadAgentId) ?? null)
                  : null;
                const chMemories = channels.service.listMemories(channel.id).map((m) => m.text);
                const chRoutines: ManifestRoutine[] = channels.routines
                  .list(channel.id)
                  .map((r) => ({
                    name: r.name,
                    instruction: r.instruction,
                    active: r.active,
                    timezone: r.timezone,
                    schedule: r.trigger.schedule,
                  }));
                manifestChannels.push({
                  key,
                  name: channel.name,
                  title: channel.title,
                  instructions: channel.instructions,
                  memberKeys,
                  leadKey,
                  memories: chMemories,
                  routines: chRoutines,
                });
              }
            }

            const manifestWorkflows: ManifestWorkflow[] = [];
            if (input.includeWorkflows) {
              const list = yield* channels.workflows.runtime
                .list()
                .pipe(Effect.orElseSucceed(() => []));
              for (const summary of list) {
                const detail = yield* channels.workflows.runtime
                  .get(summary.id)
                  .pipe(Effect.orElseSucceed(() => null));
                if (detail) {
                  manifestWorkflows.push({
                    title: detail.summary.title,
                    graph: detail.graph,
                  });
                }
              }
            }

            let settingsBlock: InstanceManifest["settings"] = null;
            if (input.includeSettings) {
              const layout = channels.sidebar.getSnapshot();
              settingsBlock = {
                sidebarFolders: layout.sections.map((section) => {
                  const assignedIds = Object.entries(layout.agentAssignments)
                    .filter(([, secId]) => secId === section.id)
                    .map(([cid]) => cid);
                  return {
                    name: section.name,
                    agentKeys: assignedIds
                      .map((cid) => agentKeyById.get(cid))
                      .filter((k): k is string => k !== undefined),
                    channelKeys: assignedIds
                      .map((cid) => channelKeyById.get(cid))
                      .filter((k): k is string => k !== undefined),
                  };
                }),
              };
            }

            const nowIso = DateTime.formatIso(yield* DateTime.now);
            const manifest: InstanceManifest = {
              format: FORMAT_NAME,
              version: FORMAT_VERSION,
              appVersion: "t3-code",
              exportedAt: nowIso,
              agents: manifestAgents,
              channels: manifestChannels,
              workflows: manifestWorkflows,
              settings: settingsBlock,
            };

            archiveEntries[MANIFEST_NAME] = new TextEncoder().encode(encodeJsonUnknown(manifest));
            const zipped = yield* Effect.try({
              try: () => zipSync(archiveEntries, { level: 6 }),
              catch: () => failed("Could not compress OpenBot instance archive."),
            });

            if (zipped.byteLength > MAX_ARCHIVE_BYTES) {
              return yield* failed("Instance archive exceeds the 64 MiB limit.");
            }

            const token = yield* random.uuidV4();
            exportsByToken.set(token, { owner, bytes: zipped });
            const stamp = nowIso.slice(0, 10);
            return {
              _tag: "exported" as const,
              token,
              fileName: `openbot-instance-${stamp}.zip`,
              size: zipped.byteLength,
              warnings,
            };
          }

          case "downloadPart": {
            const pending = exportsByToken.get(input.token);
            if (!pending || pending.owner !== owner) {
              return yield* failed("Export archive not found for this session.");
            }
            const length = Math.min(input.length, OPENBOT_TRANSFER_PART_BYTES);
            const start = Math.min(input.offset, pending.bytes.byteLength);
            const end = Math.min(start + length, pending.bytes.byteLength);
            const slice = pending.bytes.subarray(start, end);
            const done = end >= pending.bytes.byteLength;
            if (done) {
              exportsByToken.delete(input.token);
            }
            return {
              _tag: "part" as const,
              bytes: slice,
              offset: end,
              done,
            };
          }

          case "uploadOpen": {
            if (input.size > MAX_ARCHIVE_BYTES) {
              return yield* failed("Archive exceeds the 64 MiB transfer limit.");
            }
            const uploadId = yield* random.uuidV4();
            uploadsById.set(uploadId, {
              owner,
              size: input.size,
              chunks: [],
              received: 0,
            });
            return { _tag: "opened" as const, uploadId };
          }

          case "uploadPart": {
            const upload = uploadsById.get(input.uploadId);
            if (!upload || upload.owner !== owner) {
              return yield* failed("Upload session not found.");
            }
            if (input.offset !== upload.received) {
              return yield* failed("Unexpected upload byte offset.");
            }
            if (upload.received + input.bytes.byteLength > upload.size) {
              return yield* failed("Upload exceeds declared archive size.");
            }
            upload.chunks.push(input.bytes);
            upload.received += input.bytes.byteLength;
            return { _tag: "received" as const, offset: upload.received };
          }

          case "preview": {
            const upload = uploadsById.get(input.uploadId);
            if (!upload || upload.owner !== owner) {
              return yield* failed("Upload session not found.");
            }
            if (upload.received !== upload.size) {
              return yield* failed("Upload is incomplete.");
            }
            uploadsById.delete(input.uploadId);
            const full = new Uint8Array(upload.size);
            let pos = 0;
            for (const chunk of upload.chunks) {
              full.set(chunk, pos);
              pos += chunk.byteLength;
            }
            const unzipped = yield* Effect.try({
              try: () => unzipSync(full),
              catch: () => failed("Could not read ZIP archive."),
            });
            const manifestRaw = unzipped[MANIFEST_NAME];
            if (!manifestRaw) {
              return yield* failed("Archive is missing openbot-instance.json.");
            }
            const parsed = yield* Effect.try({
              try: () =>
                parseJsonUnknown(
                  new TextDecoder().decode(manifestRaw),
                ) as Partial<InstanceManifest>,
              catch: () => failed("Could not parse openbot-instance.json."),
            });
            if (parsed.format !== FORMAT_NAME || parsed.version !== FORMAT_VERSION) {
              return yield* failed("Unsupported OpenBot instance archive format.");
            }
            const manifest: InstanceManifest = {
              format: FORMAT_NAME,
              version: FORMAT_VERSION,
              appVersion: typeof parsed.appVersion === "string" ? parsed.appVersion : "openbot",
              exportedAt: typeof parsed.exportedAt === "string" ? parsed.exportedAt : "",
              agents: Array.isArray(parsed.agents) ? parsed.agents : [],
              channels: Array.isArray(parsed.channels) ? parsed.channels : [],
              workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
              settings: parsed.settings ?? null,
            };

            const existingNames = new Set(
              channels.bots.all().map((b) => b.name.trim().toLowerCase()),
            );

            const previewAgents: OpenBotTransferPreviewAgent[] = manifest.agents.map((a) => ({
              key: a.key,
              name: a.name,
              title: a.title,
              memoryCount: a.memories.length,
              routineCount: a.routines.length,
              fileCount: a.fileCount,
              fileBytes: a.fileBytes,
              nameExists: existingNames.has(a.name.trim().toLowerCase()),
            }));
            const previewChannels: OpenBotTransferPreviewChannel[] = manifest.channels.map((c) => ({
              key: c.key,
              name: c.name,
              title: c.title,
              memberKeys: [...c.memberKeys],
              leadKey: c.leadKey,
              memoryCount: c.memories.length,
              routineCount: c.routines.length,
            }));

            const token = yield* random.uuidV4();
            previewsByToken.set(token, { owner, manifest, files: unzipped });
            return {
              _tag: "preview" as const,
              token,
              appVersion: manifest.appVersion,
              exportedAt: manifest.exportedAt || null,
              agents: previewAgents,
              channels: previewChannels,
              workflowCount: manifest.workflows.length,
              hasSettings: manifest.settings !== null,
              warnings: [],
            };
          }

          case "discard": {
            const preview = previewsByToken.get(input.token);
            if (preview && preview.owner === owner) {
              previewsByToken.delete(input.token);
            }
            const exp = exportsByToken.get(input.token);
            if (exp && exp.owner === owner) {
              exportsByToken.delete(input.token);
            }
            return { _tag: "discarded" as const };
          }

          case "apply": {
            const pending = previewsByToken.get(input.token);
            if (!pending || pending.owner !== owner) {
              return yield* failed("Transfer preview not found or already used.");
            }
            previewsByToken.delete(input.token);

            const selectedAgentKeys = new Set(input.agentKeys);
            const selectedChannelKeys = new Set(input.channelKeys);
            const importedAgents: Array<{ id: string; name: string }> = [];
            const importedChannels: Array<{ id: string; name: string }> = [];
            const skipped: Array<{ key: string; name: string; reason: string }> = [];
            const warnings: string[] = [];
            const createdAgentIdByKey = new Map<string, string>();
            let importedWorkflows = 0;

            for (const agent of pending.manifest.agents) {
              if (!selectedAgentKeys.has(agent.key)) continue;
              const created = yield* actions
                .create({
                  name: agent.name,
                  title: agent.title,
                })
                .pipe(
                  Effect.map((bot) => ({ ok: true as const, bot })),
                  Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
                );
              if (!created.ok) {
                skipped.push({
                  key: agent.key,
                  name: agent.name,
                  reason: created.error.message,
                });
                continue;
              }
              const bot = created.bot;
              createdAgentIdByKey.set(agent.key, bot.id);
              importedAgents.push({ id: bot.id, name: bot.name });

              if (agent.instructions.trim().length > 0) {
                const current = yield* actions.readInstructions(bot.id).pipe(
                  Effect.map((r) => r.text),
                  Effect.orElseSucceed(() => ""),
                );
                yield* actions
                  .saveInstructions({ botId: bot.id, text: agent.instructions, expected: current })
                  .pipe(Effect.ignore);
              }

              if (agent.filePrefix) {
                const prefix = `${agent.filePrefix}/`;
                for (const [entryName, bytes] of Object.entries(pending.files)) {
                  if (!entryName.startsWith(prefix)) continue;
                  const rel = entryName.slice(prefix.length);
                  if (!isSafeRelPath(rel)) {
                    warnings.push(`Skipped unsafe path: ${entryName}`);
                    continue;
                  }
                  const target = path.join(bot.workspacePath, rel);
                  yield* fs
                    .makeDirectory(path.dirname(target), { recursive: true })
                    .pipe(Effect.ignore);
                  yield* fs.writeFile(target, bytes).pipe(Effect.ignore);
                }
              }

              for (const mem of agent.memories) {
                yield* Effect.try({
                  try: () =>
                    channels.botMemories.createWithInclusion(bot.id, mem.text, mem.inclusion),
                  catch: () => null,
                }).pipe(Effect.ignore);
              }

              for (const routine of agent.routines) {
                yield* Effect.try({
                  try: () =>
                    channels.agentRoutines.create({
                      agentId: bot.id,
                      name: routine.name,
                      instruction: routine.instruction,
                      schedule: routine.schedule,
                      timezone: routine.timezone || input.timezone,
                      active: routine.active,
                    }),
                  catch: () => null,
                }).pipe(Effect.ignore);
              }
            }

            const actor = {
              id: viewer.id || OPENBOT_LOCAL_MEMBER_ID,
              name: viewer.name || "You",
            };
            for (const ch of pending.manifest.channels) {
              if (!selectedChannelKeys.has(ch.key)) continue;
              const members = ch.memberKeys
                .map((k) => createdAgentIdByKey.get(k))
                .filter((botId): botId is string => botId !== undefined)
                .map((agentId) => ({ agentId }));
              if (members.length === 0) {
                skipped.push({
                  key: ch.key,
                  name: ch.name,
                  reason: "No selected members were imported for this channel.",
                });
                continue;
              }
              const leadAgentId = ch.leadKey ? (createdAgentIdByKey.get(ch.leadKey) ?? null) : null;
              const opId = yield* random.uuidV4();
              const channelId = `channel-${yield* random.uuidV4()}`;
              const createdChannel = yield* channels.service
                .command(
                  {
                    type: "save",
                    operationId: opId,
                    channelId,
                    draft: {
                      name: ch.name,
                      title: ch.title,
                      instructions: ch.instructions,
                      members,
                      leadAgentId,
                    },
                  },
                  actor,
                )
                .pipe(
                  Effect.map((c) => ({ ok: true as const, channel: c })),
                  Effect.orElseSucceed(() => ({ ok: false as const })),
                );
              if (!createdChannel.ok) {
                skipped.push({
                  key: ch.key,
                  name: ch.name,
                  reason: "Could not create channel.",
                });
                continue;
              }
              const newChannel = createdChannel.channel;
              importedChannels.push({ id: newChannel.id, name: newChannel.name });

              for (const memText of ch.memories) {
                yield* Effect.try({
                  try: () =>
                    channels.service.createMemory({ channelId: newChannel.id, text: memText }),
                  catch: () => null,
                }).pipe(Effect.ignore);
              }
              for (const routine of ch.routines) {
                yield* Effect.try({
                  try: () =>
                    channels.routines.create({
                      channelId: newChannel.id,
                      name: routine.name,
                      instruction: routine.instruction,
                      schedule: routine.schedule,
                      timezone: routine.timezone || input.timezone,
                      active: routine.active,
                    }),
                  catch: () => null,
                }).pipe(Effect.ignore);
              }
            }

            if (input.includeWorkflows) {
              for (const wf of pending.manifest.workflows) {
                const createdWf = yield* channels.workflows.runtime
                  .create({
                    title: wf.title,
                    graph: wf.graph as never,
                    paused: true,
                  })
                  .pipe(Effect.orElseSucceed(() => null));
                if (createdWf) {
                  importedWorkflows += 1;
                }
              }
            }

            yield* PubSub.publish(channels.events, { type: "bots" });
            return {
              _tag: "applied" as const,
              importedAgents,
              importedChannels,
              importedWorkflows,
              skipped,
              warnings,
            };
          }
        }
      }),
    );
  });

  return handle;
});
