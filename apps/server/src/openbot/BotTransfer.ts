// oxlint-disable effecttsgo/node-builtin-import -- Symlink-safe extraction uses node:fs O_NOFOLLOW and lstat/realpath checks.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  suggestMcpServerName,
  type McpServerConfig,
  type McpServerTransport,
} from "@t3tools/contracts/agentTools";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OPENBOT_AVATAR_HUES,
  OpenBotBotError,
  type OpenBotAvatarHue,
  type OpenBotBackupModels,
  type OpenBotBotCreateInput,
  type OpenBotInstructionsSaveInput,
} from "@t3tools/contracts/openbot";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import {
  OPENBOT_TRANSFER_PART_BYTES,
  type OpenBotTransferAction,
  type OpenBotTransferAgentSummary,
  type OpenBotTransferPreviewAgent,
  type OpenBotTransferPreviewChannel,
  type OpenBotTransferResult,
} from "@t3tools/contracts/openbotTransfer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  globalIdleCompaction,
  OPENBOT_MEMORY_REVIEW_INTERVALS,
  OPENBOT_SKILL_LEARNING_MODES,
} from "@t3tools/contracts/settings";
import {
  type AgentRoutineStore,
  type AttachmentSummary,
  type ChannelMessage,
  type ConversationMessage,
  isMessageReaction,
  isReasoningEffort,
  redactSecrets,
  type RoutineSchedule,
  WORKFLOW_UNLINKED_CONNECTION,
  WorkflowInputs,
  unzipSync,
  workflowFormatIsNewer,
  workflowGraphFormat,
  workflowGraphPlaceholders,
  workflowIdFields,
  workflowIdFollowsTrigger,
  zipSync,
} from "@t3tools/openbot-vendor";

type ImportedRoutineRun = Parameters<AgentRoutineStore["importRuns"]>[2][number];
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { resolvePicture, writePicture } from "./ChannelPictures.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const MANIFEST_NAME = "openbot-transfer.json";
const LEGACY_MANIFEST_NAME = "openbot-instance.json";
const SERVER_PREFERENCES_NAME = "server-preferences.json";
const PERSISTED_SERVER_PREFERENCES_FILE = "openbot-server-preferences.json";
const MAX_MODEL_VISIBILITY_PROVIDERS = 64;
const MAX_MODEL_VISIBILITY_MODELS = 2_000;
const SHARED_FOLDER = "shared";
const LIBRARY_FOLDER = "library";
const FORMAT_NAME = "openbot-instance-transfer";
const FORMAT_VERSION = 1;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_DECOMPRESSED_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_SKILL_BUNDLE_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_SKILL_BUNDLE_ENTRIES = 2_000;
const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_PER_AGENT = 500;
const REMOTE_COPY_TIMEOUT_MS = 120_000;
const TRANSFER_STAGING_TTL_MS = 30 * 60_000;
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  ".t3",
  ".bud",
  ".openbot",
]);
const SKIP_WORKSPACE_REL_PREFIXES = [".agents/skills", ".claude/skills"] as const;

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isAvatarHue = (value: unknown): value is OpenBotAvatarHue =>
  typeof value === "number" && (OPENBOT_AVATAR_HUES as readonly number[]).includes(value);

const isBusyMessageMode = (value: unknown): value is "queue" | "steer" =>
  value === "queue" || value === "steer";

const isTaskLimit = (value: unknown): value is 1 | 2 | 3 | 4 =>
  value === 1 || value === 2 || value === 3 || value === 4;

const normalizeMissedPolicy = (value: unknown): "run-once" | "skip" | undefined => {
  if (value === "skip") return "skip";
  if (value === "run-once" || value === "run") return "run-once";
  return undefined;
};

const SENSITIVE_KEY_RE = /(secret|token|key|password|passwd|auth|cookie|credential)/iu;

export const safeUnzipArchive = (
  bytes: Uint8Array,
  limits?: {
    readonly maxTotalBytes?: number;
    readonly maxEntries?: number;
  },
): Record<string, Uint8Array> => {
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_DECOMPRESSED_ARCHIVE_BYTES;
  const maxEntries = limits?.maxEntries ?? MAX_ARCHIVE_ENTRIES;
  let entryCount = 0;
  let declaredTotalBytes = 0;
  const unzipped = unzipSync(bytes, {
    filter: (file) => {
      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new Error("Archive exceeds maximum file entry count limit.");
      }
      const entrySize =
        typeof file.originalSize === "number" &&
        Number.isFinite(file.originalSize) &&
        file.originalSize >= 0
          ? file.originalSize
          : 0;
      declaredTotalBytes += entrySize;
      if (declaredTotalBytes > maxTotalBytes) {
        throw new Error("Archive exceeds maximum decompressed byte limit.");
      }
      return true;
    },
  });
  const entries = Object.entries(unzipped);
  if (entries.length > maxEntries) {
    throw new Error("Archive exceeds maximum file entry count limit.");
  }
  let actualTotalBytes = 0;
  for (const [, data] of entries) {
    actualTotalBytes += data.byteLength;
    if (actualTotalBytes > maxTotalBytes) {
      throw new Error("Archive exceeds maximum decompressed byte limit.");
    }
  }
  return unzipped;
};

const isEnoentError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { code?: unknown }).code === "ENOENT";

export const writeTransferFileSafely = async (
  rootDir: string,
  relPath: string,
  bytes: Uint8Array,
): Promise<boolean> => {
  const normalizedRel = relPath.replaceAll("\\", "/");
  const segments = normalizedRel.split("/").filter((seg) => seg.length > 0);
  if (segments.length === 0 || segments.some((seg) => seg === "." || seg === "..")) {
    return false;
  }
  try {
    await NodeFSP.mkdir(rootDir, { recursive: true });
    const rootStat = await NodeFSP.lstat(rootDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false;
    const realRoot = await NodeFSP.realpath(rootDir);

    let current = rootDir;
    for (let i = 0; i < segments.length - 1; i += 1) {
      current = NodePath.join(current, segments[i]!);
      try {
        const stat = await NodeFSP.lstat(current);
        if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
      } catch (error) {
        if (!isEnoentError(error)) return false;
        await NodeFSP.mkdir(current);
      }
    }

    const realParent = await NodeFSP.realpath(current);
    if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${NodePath.sep}`)) {
      return false;
    }

    const target = NodePath.join(current, segments[segments.length - 1]!);
    try {
      const targetStat = await NodeFSP.lstat(target);
      if (targetStat.isSymbolicLink() || !targetStat.isFile()) return false;
    } catch (error) {
      if (!isEnoentError(error)) return false;
    }

    const noFollow = NodeFS.constants.O_NOFOLLOW ?? 0;
    const flags =
      NodeFS.constants.O_WRONLY | NodeFS.constants.O_CREAT | NodeFS.constants.O_TRUNC | noFollow;
    const handle = await NodeFSP.open(target, flags, 0o600);
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    return true;
  } catch {
    return false;
  }
};

const sha256Hex = (bytes: Uint8Array): Effect.Effect<string> =>
  Effect.promise(async () => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy);
    return Hex.encode(new Uint8Array(digest));
  });

const redactRecordValues = (record: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = SENSITIVE_KEY_RE.test(k) ? "" : redactSecrets(v);
  }
  return out;
};

const redactUrlCredentials = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username) parsed.username = "";
    if (parsed.password) parsed.password = "";
    for (const [key, value] of Array.from(parsed.searchParams.entries())) {
      if (SENSITIVE_KEY_RE.test(key) || redactSecrets(value) !== value) {
        parsed.searchParams.set(key, "");
      }
    }
    return parsed.toString();
  } catch {
    return redactSecrets(rawUrl);
  }
};

const redactMcpArgs = (
  args: readonly string[],
): { readonly args: string[]; readonly cleared: boolean } => {
  let cleared = false;
  const next = args.map((arg, index) => {
    const separator = /[=:]/u.exec(arg);
    if (separator && separator.index > 0 && SENSITIVE_KEY_RE.test(arg.slice(0, separator.index))) {
      cleared = true;
      return arg.slice(0, separator.index + 1);
    }
    const prev = args[index - 1];
    if (
      !arg.startsWith("-") &&
      prev?.startsWith("-") &&
      !/[=:]/u.test(prev) &&
      SENSITIVE_KEY_RE.test(prev)
    ) {
      cleared = true;
      return "";
    }
    const eq = arg.indexOf("=");
    if (eq > 0 && /^https?:\/\//iu.test(arg.slice(eq + 1))) {
      const redacted = redactUrlCredentials(arg.slice(eq + 1));
      if (redacted !== arg.slice(eq + 1)) cleared = true;
      return arg.slice(0, eq + 1) + redacted;
    }
    if (/^https?:\/\//iu.test(arg)) {
      const redacted = redactUrlCredentials(arg);
      if (redacted !== arg) cleared = true;
      return redacted;
    }
    const redacted = redactSecrets(arg);
    if (redacted !== arg) cleared = true;
    return redacted;
  });
  return { args: next, cleared };
};

export interface ValidatedWebhookTrigger {
  readonly kind: "webhook";
  readonly url: null;
  readonly eventType: string | null;
  readonly filters: Array<{
    readonly pointer: string;
    readonly value: string | number | boolean | null;
  }>;
}

const MAX_WEBHOOK_EVENT_TYPE_LENGTH = 256;
const MAX_WEBHOOK_FILTERS = 50;
const MAX_WEBHOOK_POINTER_LENGTH = 2_048;

const isValidEventFilterPointer = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= MAX_WEBHOOK_POINTER_LENGTH &&
  (value === "" || (value.startsWith("/") && !/~(?![01])/u.test(value)));

const isValidEventScalar = (value: unknown): value is string | number | boolean | null =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

export const validateWebhookRoutineTrigger = (
  rawTrigger: unknown,
  rawRoutine?: Record<string, unknown>,
): ValidatedWebhookTrigger | null => {
  let candidate: Record<string, unknown> | null = null;
  if (isRecord(rawTrigger)) {
    if (rawTrigger.kind !== "webhook") return null;
    candidate = rawTrigger;
  } else if (
    rawTrigger === undefined &&
    rawRoutine &&
    ("eventType" in rawRoutine || "filters" in rawRoutine)
  ) {
    // Support upstream OpenBot flat webhook routine shape: { eventType, filters }.
    candidate = rawRoutine;
  } else {
    return null;
  }

  const rawEventType = candidate.eventType;
  if (rawEventType !== null && typeof rawEventType !== "string") return null;
  if (
    typeof rawEventType === "string" &&
    (rawEventType.length > MAX_WEBHOOK_EVENT_TYPE_LENGTH ||
      /[\u0000-\u001f\u007f]/u.test(rawEventType))
  ) {
    return null;
  }

  if (!Array.isArray(candidate.filters) || candidate.filters.length > MAX_WEBHOOK_FILTERS) {
    return null;
  }
  const filters: Array<{
    readonly pointer: string;
    readonly value: string | number | boolean | null;
  }> = [];
  for (const item of candidate.filters) {
    if (
      !isRecord(item) ||
      !isValidEventFilterPointer(item.pointer) ||
      !isValidEventScalar(item.value)
    ) {
      return null;
    }
    filters.push({ pointer: item.pointer, value: item.value });
  }
  return {
    kind: "webhook",
    url: null,
    eventType: rawEventType,
    filters,
  };
};

const sanitizeImportedMcpServer = (
  raw: Record<string, unknown>,
): { readonly name: string; readonly config: McpServerConfig } | null => {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name || name.length > 128) return null;

  const toVarList = (
    value: unknown,
  ): Array<{ name: string; value: string; sensitive: boolean }> => {
    const out: Array<{ name: string; value: string; sensitive: boolean }> = [];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (!isRecord(item)) continue;
        const varName =
          typeof item.name === "string"
            ? item.name.trim()
            : typeof item.key === "string"
              ? item.key.trim()
              : "";
        if (!varName) continue;
        // Always import secret/header/env values as empty placeholders; never import literal "[REDACTED]" or raw secrets.
        out.push({ name: varName, value: "", sensitive: true });
      }
    } else if (isRecord(value)) {
      for (const key of Object.keys(value)) {
        const varName = key.trim();
        if (!varName) continue;
        out.push({ name: varName, value: "", sensitive: true });
      }
    }
    return out;
  };

  const sanitizeOAuth = (value: unknown) => {
    if (!isRecord(value) || typeof value.clientId !== "string" || !value.clientId.trim()) {
      return undefined;
    }
    const issuer =
      typeof value.issuer === "string" && value.issuer.trim().length > 0
        ? value.issuer.trim()
        : undefined;
    const tokenEndpoint =
      typeof value.tokenEndpoint === "string" && value.tokenEndpoint.trim().length > 0
        ? value.tokenEndpoint.trim()
        : undefined;
    const scope =
      typeof value.scope === "string" && value.scope.trim().length > 0
        ? value.scope.trim()
        : undefined;
    return {
      clientId: value.clientId.trim(),
      ...(issuer !== undefined ? { issuer } : {}),
      ...(tokenEndpoint !== undefined ? { tokenEndpoint } : {}),
      ...(scope !== undefined ? { scope } : {}),
      ...(isRecord(value.clientSecret) ? { clientSecret: { value: "", sensitive: true } } : {}),
    };
  };

  // Support both T3 nested `{ transport: { type: "stdio"|"http", ... } }` and OpenBot flat `{ transport: "stdio"|"http", command, args, env, url, headers }`.
  let transport: McpServerTransport | null = null;
  if (isRecord(raw.transport)) {
    const t = raw.transport;
    if (t.type === "stdio" && typeof t.command === "string" && t.command.trim().length > 0) {
      const args = Array.isArray(t.args)
        ? t.args.filter((a): a is string => typeof a === "string")
        : [];
      const cwd = typeof t.cwd === "string" && t.cwd.trim().length > 0 ? t.cwd.trim() : undefined;
      transport = {
        type: "stdio",
        command: t.command.trim(),
        args,
        ...(cwd ? { cwd } : {}),
        env: toVarList(t.env),
      };
    } else if (t.type === "http" && typeof t.url === "string") {
      const parsed = URL.parse(t.url.trim());
      if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
        const oauth = sanitizeOAuth(t.oauth);
        transport = {
          type: "http",
          url: redactUrlCredentials(parsed.href),
          headers: toVarList(t.headers),
          ...(oauth !== undefined ? { oauth } : {}),
        };
      }
    }
  } else if (raw.transport === "stdio" && typeof raw.command === "string" && raw.command.trim()) {
    const args = Array.isArray(raw.args)
      ? raw.args.filter((a): a is string => typeof a === "string")
      : [];
    const cwd =
      typeof raw.workingDirectory === "string" && raw.workingDirectory.trim().length > 0
        ? raw.workingDirectory.trim()
        : typeof raw.cwd === "string" && raw.cwd.trim().length > 0
          ? raw.cwd.trim()
          : undefined;
    transport = {
      type: "stdio",
      command: raw.command.trim(),
      args,
      ...(cwd ? { cwd } : {}),
      env: toVarList(raw.env),
    };
  } else if (raw.transport === "http" && typeof raw.url === "string") {
    const parsed = URL.parse(raw.url.trim());
    if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
      const oauth = sanitizeOAuth(raw.oauth);
      transport = {
        type: "http",
        url: redactUrlCredentials(parsed.href),
        headers: toVarList(raw.headers),
        ...(oauth !== undefined ? { oauth } : {}),
      };
    }
  }
  if (!transport) return null;
  return {
    name,
    config: {
      // Never auto-enable imported MCP servers from untrusted archives.
      enabled: false,
      transport,
    },
  };
};

const AGENT_FINISHED_RUN_STATUSES = new Set(["succeeded", "failed", "interrupted", "cancelled"]);
const CHANNEL_FINISHED_RUN_STATUSES = new Set(["succeeded", "failed", "cancelled"]);
const ALL_RUN_STATUSES = new Set([
  "queued",
  "running",
  "needs-attention",
  "succeeded",
  "failed",
  "interrupted",
  "cancelled",
]);

const normalizeIsoTimestamp = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return DateTime.formatIso(DateTime.makeUnsafe(parsed));
};

const decodeTransferRuns = (values: unknown, isChannel: boolean): ImportedRoutineRun[] => {
  if (!Array.isArray(values)) return [];
  const out: ImportedRoutineRun[] = [];
  for (const value of values.slice(0, 50)) {
    if (!isRecord(value)) continue;
    const kind = value.kind;
    if (kind !== "scheduled" && kind !== "manual") continue;
    const scheduledFor = normalizeIsoTimestamp(value.scheduledFor);
    const createdAt = normalizeIsoTimestamp(value.createdAt);
    const updatedAt = normalizeIsoTimestamp(value.updatedAt);
    if (!scheduledFor || !createdAt || !updatedAt) continue;
    if (
      typeof value.routineName !== "string" ||
      !value.routineName ||
      typeof value.instruction !== "string" ||
      !value.instruction
    ) {
      continue;
    }
    const rawStatus = typeof value.status === "string" ? value.status : "";
    if (!ALL_RUN_STATUSES.has(rawStatus)) continue;
    const status = (
      isChannel
        ? CHANNEL_FINISHED_RUN_STATUSES.has(rawStatus)
          ? rawStatus
          : "cancelled"
        : AGENT_FINISHED_RUN_STATUSES.has(rawStatus)
          ? rawStatus
          : "interrupted"
    ) as ImportedRoutineRun["status"];
    const error = typeof value.error === "string" ? value.error.slice(0, 4000) : null;
    out.push({
      kind,
      ...(typeof value.source === "string" ? { source: value.source as never } : {}),
      scheduledFor,
      routineName: value.routineName,
      instruction: value.instruction,
      status,
      error,
      createdAt,
      updatedAt,
    });
  }
  return out;
};

interface ManifestRoutineFlowPosition {
  readonly agentKey: string;
  readonly nodeKey: string;
  readonly x: number;
  readonly y: number;
}

interface ManifestMemory {
  readonly text: string;
  readonly inclusion: "essential" | "searchable";
}

interface ManifestRoutine {
  readonly key?: string | undefined;
  readonly name: string;
  readonly instruction: string;
  readonly active: boolean;
  readonly timezone: string;
  readonly schedule: RoutineSchedule;
  readonly limitPolicy?: "wait" | "skip" | undefined;
  readonly missedPolicy?: "run-once" | "skip" | undefined;
  readonly runIn?: "chat" | "thread" | undefined;
  readonly checkScript?: string | undefined;
  readonly runs?: ReadonlyArray<unknown> | undefined;
}

interface ManifestWebhookRoutine {
  readonly key?: string | undefined;
  readonly name: string;
  readonly instruction: string;
  readonly active: boolean;
  readonly timezone: string;
  readonly eventType?: string | null | undefined;
  readonly filters?: ValidatedWebhookTrigger["filters"] | undefined;
  readonly trigger: unknown;
  readonly limitPolicy?: "wait" | "skip" | undefined;
  readonly missedPolicy?: "run-once" | "skip" | undefined;
  readonly runIn?: "chat" | "thread" | undefined;
}

interface ManifestRoutineFlow {
  readonly routineKey: string;
  readonly fromAgentKey: string;
  readonly toAgentKey: string;
  readonly instruction: string;
}

interface ManifestSharedSkill {
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly files: ReadonlyArray<string>;
}

interface ManifestChannelFile {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly archivePath: string;
}

interface ManifestAgent {
  readonly key: string;
  readonly name: string;
  readonly title: string;
  readonly instructions: string;
  readonly avatarSeed?: string | undefined;
  readonly avatarHue?: OpenBotAvatarHue | null | undefined;
  readonly avatar?: string | null | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly notifications?: boolean | undefined;
  readonly busyMessageMode?: "queue" | "steer" | undefined;
  readonly taskLimit?: 1 | 2 | 3 | 4 | null | undefined;
  readonly access?: "workspace" | "full" | undefined;
  readonly folderCount?: number | undefined;
  readonly additionalFolders?: ReadonlyArray<string> | undefined;
  readonly excludedFolders?: ReadonlyArray<string> | undefined;
  readonly backupModels?: OpenBotBackupModels | null | undefined;
  readonly skills?: ReadonlyArray<string> | undefined;
  readonly memories: ReadonlyArray<ManifestMemory>;
  readonly archivedMemories?: ReadonlyArray<string> | undefined;
  readonly routines: ReadonlyArray<ManifestRoutine>;
  readonly webhookRoutines?: ReadonlyArray<ManifestWebhookRoutine> | undefined;
  readonly filePrefix: string | null;
  readonly fileCount: number;
  readonly fileBytes: number;
  readonly historyFile?: string | null | undefined;
  readonly historyThreadCount?: number | undefined;
}

interface ManifestChannel {
  readonly key: string;
  readonly name: string;
  readonly title: string;
  readonly instructions: string;
  readonly memberKeys: ReadonlyArray<string>;
  readonly leadKey: string | null;
  readonly isolated?: boolean | undefined;
  readonly folders?: ReadonlyArray<string> | undefined;
  readonly icon?: unknown;
  readonly image?: string | null | undefined;
  readonly archived?: boolean | undefined;
  readonly memories: ReadonlyArray<string>;
  readonly routines: ReadonlyArray<ManifestRoutine>;
  readonly webhookRoutines?: ReadonlyArray<ManifestWebhookRoutine> | undefined;
  readonly messagesFile?: string | null | undefined;
  readonly messagesFiles?: ReadonlyArray<string> | undefined;
  readonly messageCount?: number | undefined;
  readonly files?: ReadonlyArray<ManifestChannelFile> | undefined;
}

interface ManifestWorkflow {
  readonly title: string;
  readonly graph: unknown;
  readonly format?: number | undefined;
  readonly relink?: boolean | undefined;
}

function remapTransferWorkflowGraph(
  rawGraph: unknown,
  idMaps: {
    readonly agent?: ReadonlyMap<string, string>;
    readonly channel?: ReadonlyMap<string, string>;
  },
  unlinkConnections: boolean,
): { readonly graph: unknown; readonly unlinked: boolean } {
  if (!rawGraph || typeof rawGraph !== "object" || Array.isArray(rawGraph)) {
    return { graph: rawGraph, unlinked: false };
  }
  const graph = rawGraph as {
    readonly nodes?: ReadonlyArray<{
      readonly id: string;
      readonly kind: string;
      readonly at: { readonly x: number; readonly y: number };
      readonly fields?: Record<string, unknown>;
    }>;
    readonly edges?: ReadonlyArray<unknown>;
    readonly strokes?: ReadonlyArray<unknown>;
  };
  if (!Array.isArray(graph.nodes)) {
    return { graph: rawGraph, unlinked: false };
  }
  let unlinked = false;
  const remappedNodes = graph.nodes.map((node) => {
    const rawFields =
      node.fields && typeof node.fields === "object" && !Array.isArray(node.fields)
        ? { ...node.fields }
        : {};
    const fieldsMeta = workflowIdFields(node.kind as Parameters<typeof workflowIdFields>[0]);
    const hasConnection = fieldsMeta.some(
      (field) =>
        field.id === "connection" &&
        typeof rawFields[field.name] === "string" &&
        (rawFields[field.name] as string).trim().length > 0 &&
        !workflowIdFollowsTrigger(field, rawFields[field.name] as string),
    );
    for (const field of fieldsMeta) {
      const value = rawFields[field.name];
      if (typeof value !== "string" || value.trim().length === 0) continue;
      if (workflowIdFollowsTrigger(field, value)) continue;
      if (field.id === "agent" && idMaps.agent) {
        rawFields[field.name] = idMaps.agent.get(value) ?? "";
      } else if (field.id === "channel" && idMaps.channel) {
        rawFields[field.name] = idMaps.channel.get(value) ?? "";
      } else if (field.id === "file") {
        rawFields[field.name] = "";
      } else if (unlinkConnections && hasConnection) {
        if (field.id === "connection") {
          rawFields[field.name] = WORKFLOW_UNLINKED_CONNECTION;
          unlinked = true;
        } else if (field.id === "place") {
          rawFields[field.name] = "";
        }
      }
    }
    if (unlinkConnections && hasConnection && typeof rawFields.roles === "string") {
      rawFields.roles = "";
    }
    return { ...node, fields: rawFields };
  });
  return {
    graph: {
      ...graph,
      nodes: remappedNodes,
    },
    unlinked,
  };
}

interface ManifestSidebarFolder {
  readonly name: string;
  readonly parentName?: string | null | undefined;
  readonly agentKeys: ReadonlyArray<string>;
  readonly channelKeys: ReadonlyArray<string>;
}

interface InstanceManifest {
  readonly format: typeof FORMAT_NAME;
  readonly version: typeof FORMAT_VERSION;
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly exporter?: string | null | undefined;
  readonly agents: ReadonlyArray<ManifestAgent>;
  readonly channels: ReadonlyArray<ManifestChannel>;
  readonly workflows: ReadonlyArray<ManifestWorkflow>;
  readonly shared?: string | null | undefined;
  readonly sharedSkills?: ReadonlyArray<ManifestSharedSkill> | undefined;
  readonly settings: {
    readonly sidebarFolders: ReadonlyArray<ManifestSidebarFolder>;
    readonly mcpServers?: ReadonlyArray<Record<string, unknown>> | undefined;
    readonly routineFlows?: ReadonlyArray<ManifestRoutineFlow> | undefined;
    readonly routineFlowPositions?: ReadonlyArray<ManifestRoutineFlowPosition> | undefined;
  } | null;
  readonly serverPreferences?: ExportedServerPreferences | null | undefined;
  readonly serverPreferencesFile?: string | null | undefined;
}

interface SerializedPin {
  readonly pinnedAt: string;
  readonly pinnedByKind: "person" | "agent";
  readonly pinnedById: string | null;
  readonly pinnedByName: string | null;
}

interface SerializedReaction {
  readonly emoji: string;
  readonly actor: { readonly kind: "user" } | { readonly kind: "agent"; readonly agentKey: string };
}

interface SerializedChannelMessage {
  readonly id: string;
  readonly author: {
    readonly kind: "member" | "agent" | "coordinator";
    readonly id: string;
    readonly name: string;
  };
  readonly superseded: boolean;
  readonly message: {
    readonly author: ConversationMessage["author"];
    readonly text: string;
    readonly createdAt: string;
    readonly status: ConversationMessage["status"];
    readonly itemType?: string | undefined;
    readonly source?: ConversationMessage["source"] | undefined;
    readonly senderAgentKey?: string | undefined;
    readonly senderMember?: { readonly id: string; readonly name: string } | undefined;
    readonly replyToMessageId?: string | null | undefined;
    readonly reaction?: string | null | undefined;
    readonly reactions?: ReadonlyArray<SerializedReaction> | undefined;
    readonly attachments?: ReadonlyArray<AttachmentSummary> | undefined;
  };
  readonly pinned?: SerializedPin | undefined;
}

interface SerializedHistoryMessage {
  readonly id: string;
  readonly author: ConversationMessage["author"];
  readonly text: string;
  readonly createdAt: string;
  readonly status: ConversationMessage["status"];
  readonly itemType?: string | undefined;
  readonly source?: ConversationMessage["source"] | undefined;
  readonly senderAgentKey?: string | undefined;
  readonly replyToMessageId?: string | null | undefined;
  readonly reaction?: string | null | undefined;
  readonly attachments?: ReadonlyArray<AttachmentSummary> | undefined;
}

interface SerializedHistoryThread {
  readonly title: string;
  readonly origin: "user" | "agent";
  readonly titleSource: "auto" | "agent" | "user";
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<SerializedHistoryMessage>;
}

interface SerializedHistoryFile {
  readonly threads: ReadonlyArray<SerializedHistoryThread>;
}

interface ExportedServerPreferences {
  readonly openbotSkillLearning?: (typeof OPENBOT_SKILL_LEARNING_MODES)[number] | undefined;
  readonly openbotMemoryReviewInterval?:
    | (typeof OPENBOT_MEMORY_REVIEW_INTERVALS)[number]
    | undefined;
  readonly timezone?: string | null | undefined;
  readonly personality?: string | { readonly text: string } | undefined;
  readonly sharedInstructions?: string | { readonly text: string } | undefined;
  readonly busyMessageMode?: "queue" | "steer" | { readonly mode: "queue" | "steer" } | undefined;
  readonly memoryLimit?: number | { readonly limit: number } | undefined;
  readonly memoryReview?:
    | { readonly every?: number | undefined; readonly interval?: number | undefined }
    | undefined;
  readonly skillLearning?:
    | { readonly mode: (typeof OPENBOT_SKILL_LEARNING_MODES)[number] }
    | undefined;
  readonly browsingMemory?: { readonly enabled: boolean } | undefined;
  readonly turnLimits?:
    | {
        readonly maxTurnsPerRun?: number | null | undefined;
        readonly maxAgents?: number | null | undefined;
        readonly agentTaskLimit?: number | null | undefined;
      }
    | undefined;
  readonly extraPreferences?: Readonly<Record<string, unknown>> | undefined;
  readonly sidebarFolders?: ReadonlyArray<ManifestSidebarFolder> | undefined;
  readonly sidebarOrder?:
    | ReadonlyArray<{ readonly kind: "agent" | "channel"; readonly key: string }>
    | undefined;
}

interface PendingExport {
  readonly owner: string;
  readonly filePath: string;
  readonly size: number;
  readonly sha256: string;
  readonly expiresAt: number;
}

interface PendingUpload {
  readonly owner: string;
  readonly size: number;
  readonly filePath: string;
  received: number;
  readonly expiresAt: number;
}

interface PendingPreview {
  readonly owner: string;
  readonly manifest: InstanceManifest;
  readonly filePath: string;
  readonly sha256: string;
  readonly expiresAt: number;
}

export interface BotTransferViewer {
  readonly id: string;
  readonly name: string;
  readonly admin: boolean;
}

export interface BotTransferImportOptions {
  readonly agentKeys?: ReadonlyArray<string> | undefined;
  readonly channelKeys?: ReadonlyArray<string> | undefined;
  readonly includeChannelMessages?: boolean | undefined;
  readonly includeHistory?: boolean | undefined;
  readonly includeWorkflows?: boolean | undefined;
  readonly includeSettings?: boolean | undefined;
  readonly includeServerPreferences?: boolean | undefined;
  readonly timezone?: string | undefined;
  readonly viewer?: BotTransferViewer | undefined;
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

type AppliedResult = Extract<OpenBotTransferResult, { readonly _tag: "applied" }>;

const failed = (message: string) => new OpenBotBotError({ reason: "failed", message });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

const normalizeStatus = (status: unknown): ConversationMessage["status"] => {
  if (status === "completed" || status === "failed" || status === "interrupted") return status;
  return "interrupted";
};

const normalizeAuthor = (author: unknown): ConversationMessage["author"] => {
  if (author === "user" || author === "assistant" || author === "agent" || author === "system") {
    return author;
  }
  return "assistant";
};

const normalizeSource = (source: unknown): ConversationMessage["source"] => {
  if (
    source === "user" ||
    source === "assistant" ||
    source === "agent" ||
    source === "system" ||
    source === "routine"
  ) {
    return source;
  }
  return undefined;
};

const validateRemoteTargetUrl = (raw: string): URL | null => {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:") {
      return parsed;
    }
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
};

const isSkillLearningMode = (
  value: unknown,
): value is (typeof OPENBOT_SKILL_LEARNING_MODES)[number] =>
  typeof value === "string" && (OPENBOT_SKILL_LEARNING_MODES as readonly string[]).includes(value);

const isMemoryReviewInterval = (
  value: unknown,
): value is (typeof OPENBOT_MEMORY_REVIEW_INTERVALS)[number] =>
  typeof value === "number" &&
  (OPENBOT_MEMORY_REVIEW_INTERVALS as readonly number[]).includes(value);

const tableExists = (channels: OpenBotChannels["Service"], name: string): boolean =>
  channels.database.connection
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

const serializeReactions = (
  reactions: ConversationMessage["reactions"],
  agentKeyById: ReadonlyMap<string, string>,
): ReadonlyArray<SerializedReaction> | undefined => {
  if (!Array.isArray(reactions) || reactions.length === 0) return undefined;
  const serialized: SerializedReaction[] = [];
  for (const item of reactions) {
    if (!isMessageReaction(item.emoji)) continue;
    if (item.actor.kind === "user") {
      serialized.push({ emoji: item.emoji, actor: { kind: "user" } });
    } else if (item.actor.kind === "agent") {
      const agentKey = agentKeyById.get(item.actor.agentId);
      if (agentKey) {
        serialized.push({ emoji: item.emoji, actor: { kind: "agent", agentKey } });
      }
    }
  }
  return serialized.length > 0 ? serialized : undefined;
};

const restoreReactions = (
  reactions: ReadonlyArray<SerializedReaction> | undefined,
  createdAgentIdByKey: ReadonlyMap<string, string>,
): ConversationMessage["reactions"] => {
  if (!Array.isArray(reactions) || reactions.length === 0) return undefined;
  const restored: NonNullable<ConversationMessage["reactions"]> = [];
  for (const item of reactions) {
    if (!isRecord(item) || !isMessageReaction(item.emoji) || !isRecord(item.actor)) continue;
    if (item.actor.kind === "user") {
      restored.push({ emoji: item.emoji, actor: { kind: "user" } });
    } else if (item.actor.kind === "agent" && typeof item.actor.agentKey === "string") {
      const agentId = createdAgentIdByKey.get(item.actor.agentKey);
      if (agentId) {
        restored.push({ emoji: item.emoji, actor: { kind: "agent", agentId } });
      }
    }
  }
  return restored.length > 0 ? restored : undefined;
};

const readChannelPins = (
  channels: OpenBotChannels["Service"],
  channelId: string,
  agentKeyById: ReadonlyMap<string, string>,
): Map<string, SerializedPin> => {
  const pins = new Map<string, SerializedPin>();
  if (!tableExists(channels, "projection_pinned_thread_messages")) return pins;
  const threadIds = channels.service.store.contextThreads(channelId);
  if (threadIds.length === 0) return pins;
  const db = channels.database.connection;
  const stmt = db.prepare(
    "SELECT message_id, pinned_at, pinned_by_kind, pinned_by_id, pinned_by_name FROM projection_pinned_thread_messages WHERE thread_id = ?",
  );
  for (const threadId of threadIds) {
    const rows = stmt.all(threadId);
    for (const row of rows) {
      const messageId = typeof row.message_id === "string" ? row.message_id : null;
      const pinnedAt = typeof row.pinned_at === "string" ? row.pinned_at : null;
      const kind =
        row.pinned_by_kind === "agent" || row.pinned_by_kind === "person"
          ? row.pinned_by_kind
          : null;
      if (!messageId || !pinnedAt || !kind) continue;
      const rawId = typeof row.pinned_by_id === "string" ? row.pinned_by_id : null;
      const mappedId = kind === "agent" && rawId ? (agentKeyById.get(rawId) ?? null) : rawId;
      if (kind === "agent" && !mappedId) continue;
      pins.set(messageId, {
        pinnedAt,
        pinnedByKind: kind,
        pinnedById: mappedId,
        pinnedByName: typeof row.pinned_by_name === "string" ? row.pinned_by_name : null,
      });
    }
  }
  return pins;
};

const exportChannelMessagesForArchive = (
  channels: OpenBotChannels["Service"],
  channelId: string,
  agentKeyById: ReadonlyMap<string, string>,
): SerializedChannelMessage[] => {
  const pins = readChannelPins(channels, channelId, agentKeyById);
  const rawMessages = channels.service.store.messages(channelId);
  const out: SerializedChannelMessage[] = [];
  for (const entry of rawMessages) {
    let author = entry.author;
    if (author.kind === "agent") {
      const mappedKey = agentKeyById.get(author.id);
      if (!mappedKey) continue;
      author = { ...author, id: mappedKey };
    }
    const senderAgentKey = entry.message.senderAgentId
      ? agentKeyById.get(entry.message.senderAgentId)
      : undefined;
    const reactions = serializeReactions(entry.message.reactions, agentKeyById);
    const pinned = pins.get(entry.id);
    out.push({
      id: entry.id,
      author: { kind: author.kind, id: author.id, name: author.name },
      superseded: entry.superseded,
      message: {
        author: entry.message.author,
        text: entry.message.text,
        createdAt: entry.message.createdAt,
        status: normalizeStatus(entry.message.status),
        ...(entry.message.itemType !== undefined ? { itemType: entry.message.itemType } : {}),
        ...(entry.message.source !== undefined ? { source: entry.message.source } : {}),
        ...(senderAgentKey !== undefined ? { senderAgentKey } : {}),
        ...(entry.message.senderMember !== undefined
          ? {
              senderMember: {
                id: entry.message.senderMember.id,
                name: entry.message.senderMember.name,
              },
            }
          : {}),
        ...(entry.message.replyToMessageId !== undefined
          ? { replyToMessageId: entry.message.replyToMessageId }
          : {}),
        ...(entry.message.reaction !== undefined ? { reaction: entry.message.reaction } : {}),
        ...(reactions !== undefined ? { reactions } : {}),
        ...(entry.message.attachments?.length ? { attachments: entry.message.attachments } : {}),
      },
      ...(pinned !== undefined ? { pinned } : {}),
    });
  }
  return out;
};

const parseV2HistoryMessages = (
  msgRows: ReadonlyArray<Record<string, unknown>>,
  agentKeyById: ReadonlyMap<string, string>,
  fallbackIso: string,
): SerializedHistoryMessage[] => {
  const messages: SerializedHistoryMessage[] = [];
  for (const mrow of msgRows) {
    const rawJson = typeof mrow.payload_json === "string" ? mrow.payload_json : "";
    let parsedMsg: Record<string, unknown> | null = null;
    try {
      const decoded = parseJsonUnknown(rawJson);
      if (isRecord(decoded)) parsedMsg = decoded;
    } catch {
      parsedMsg = null;
    }
    const id =
      typeof mrow.message_id === "string" && mrow.message_id.length > 0
        ? mrow.message_id
        : typeof parsedMsg?.id === "string"
          ? parsedMsg.id
          : null;
    if (!id) continue;
    const text = typeof parsedMsg?.text === "string" ? parsedMsg.text : "";
    const createdAt =
      typeof mrow.created_at === "string"
        ? mrow.created_at
        : typeof parsedMsg?.createdAt === "string"
          ? parsedMsg.createdAt
          : fallbackIso;
    const rawRole = typeof mrow.role === "string" ? mrow.role : parsedMsg?.role;
    const author: ConversationMessage["author"] =
      rawRole === "assistant" || rawRole === "agent"
        ? "agent"
        : normalizeAuthor(parsedMsg?.author ?? rawRole);
    const rawSenderId =
      typeof parsedMsg?.senderAgentId === "string" ? parsedMsg.senderAgentId : undefined;
    const senderAgentKey = rawSenderId ? agentKeyById.get(rawSenderId) : undefined;
    const replyTo =
      typeof parsedMsg?.replyToMessageId === "string" || parsedMsg?.replyToMessageId === null
        ? parsedMsg.replyToMessageId
        : undefined;
    const reaction =
      typeof parsedMsg?.reaction === "string" && isMessageReaction(parsedMsg.reaction)
        ? parsedMsg.reaction
        : undefined;
    const itemType = typeof parsedMsg?.itemType === "string" ? parsedMsg.itemType : undefined;
    const source = normalizeSource(parsedMsg?.source);
    messages.push({
      id,
      author,
      text,
      createdAt,
      status: normalizeStatus(parsedMsg?.status),
      ...(itemType !== undefined ? { itemType } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(senderAgentKey !== undefined ? { senderAgentKey } : {}),
      ...(replyTo !== undefined ? { replyToMessageId: replyTo } : {}),
      ...(reaction !== undefined ? { reaction } : {}),
    });
  }
  return messages;
};

const toV2HistoryThread = (
  row: Record<string, unknown>,
  messages: SerializedHistoryMessage[],
  fallbackIso: string,
): SerializedHistoryThread | null => {
  const threadId = typeof row.thread_id === "string" ? row.thread_id : null;
  if (!threadId || messages.length === 0) return null;
  let parsedThread: Record<string, unknown> | null = null;
  if (typeof row.payload_json === "string" && row.payload_json.length > 0) {
    try {
      const decoded = parseJsonUnknown(row.payload_json);
      if (isRecord(decoded)) parsedThread = decoded;
    } catch {
      parsedThread = null;
    }
  }
  const origin = parsedThread?.origin === "agent" ? ("agent" as const) : ("user" as const);
  const rawTitleSource = parsedThread?.titleSource;
  const titleSource =
    rawTitleSource === "auto" || rawTitleSource === "user" || rawTitleSource === "agent"
      ? rawTitleSource
      : ("auto" as const);
  return {
    title: typeof row.title === "string" ? row.title : "",
    origin,
    titleSource,
    archived: row.archived_at !== null && row.archived_at !== undefined,
    createdAt: typeof row.created_at === "string" ? row.created_at : fallbackIso,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : fallbackIso,
    messages,
  };
};

const sqlClientTableColumns = Effect.fn("OpenBot.transferSqlColumns")(function* (
  sql: SqlClient.SqlClient,
  tableName: string,
): Effect.fn.Return<Set<string>> {
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info(${tableName})
  `.pipe(Effect.orElseSucceed(() => []));
  return new Set(rows.map((r) => r.name));
});

const exportBotHistoryForArchive = Effect.fn("OpenBot.transferExportHistory")(function* (
  channels: OpenBotChannels["Service"],
  botId: string,
  botProjectId: string,
  agentKeyById: ReadonlyMap<string, string>,
  fallbackIso: string,
  sqlClientOpt: Option.Option<SqlClient.SqlClient>,
): Effect.fn.Return<SerializedHistoryThread[]> {
  // 1. Prefer T3's real orchestration_v2_projection_threads / orchestration_v2_projection_messages via SqlClient.
  if (Option.isSome(sqlClientOpt) && botProjectId.length > 0) {
    const sql = sqlClientOpt.value;
    const threadCols = yield* sqlClientTableColumns(sql, "orchestration_v2_projection_threads");
    const msgCols = yield* sqlClientTableColumns(sql, "orchestration_v2_projection_messages");
    if (threadCols.size > 0 && msgCols.size > 0) {
      const selectArchived = threadCols.has("archived_at")
        ? sql`archived_at`
        : sql`NULL AS archived_at`;
      const selectCreated = threadCols.has("created_at")
        ? sql`created_at`
        : sql`${fallbackIso} AS created_at`;
      const selectUpdated = threadCols.has("updated_at")
        ? sql`updated_at`
        : sql`${fallbackIso} AS updated_at`;
      const v2Threads = yield* sql<Record<string, unknown>>`
        SELECT thread_id, title, ${selectCreated}, ${selectUpdated}, ${selectArchived}, payload_json
          FROM orchestration_v2_projection_threads
         WHERE project_id = ${botProjectId}
           AND deleted_at IS NULL
           AND thread_id NOT LIKE 'openbot:%'
           AND thread_id NOT LIKE 'inbox-%'
           AND thread_id NOT LIKE 'routine-%'
           AND COALESCE(json_extract(payload_json, '$.lineage.workflowStep'), 0) != 1
         ORDER BY created_at ASC, thread_id ASC
      `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>));
      const collected: SerializedHistoryThread[] = [];
      for (const row of v2Threads) {
        const threadId = typeof row.thread_id === "string" ? row.thread_id : null;
        if (!threadId) continue;
        const msgRows = yield* sql<Record<string, unknown>>`
          SELECT message_id, role, created_at, payload_json
            FROM orchestration_v2_projection_messages
           WHERE thread_id = ${threadId}
             AND streaming = 0
           ORDER BY created_at ASC, message_id ASC
        `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>));
        const messages = parseV2HistoryMessages(msgRows, agentKeyById, fallbackIso);
        const thread = toV2HistoryThread(row, messages, fallbackIso);
        if (thread) collected.push(thread);
      }
      if (collected.length > 0) return collected;
    }
  }

  // 2. Check if orchestration_v2 tables exist directly on channels.database.connection.
  const db = channels.database.connection;
  if (
    botProjectId.length > 0 &&
    tableExists(channels, "orchestration_v2_projection_threads") &&
    tableExists(channels, "orchestration_v2_projection_messages")
  ) {
    const v2ThreadRows = db
      .prepare(
        `SELECT thread_id, title, created_at, updated_at, archived_at, payload_json
           FROM orchestration_v2_projection_threads
          WHERE project_id = ?
            AND deleted_at IS NULL
            AND thread_id NOT LIKE 'openbot:%'
            AND thread_id NOT LIKE 'inbox-%'
            AND thread_id NOT LIKE 'routine-%'
            AND COALESCE(json_extract(payload_json, '$.lineage.workflowStep'), 0) != 1
          ORDER BY created_at ASC, thread_id ASC`,
      )
      .all(botProjectId) as Array<Record<string, unknown>>;
    const v2MsgStmt = db.prepare(
      `SELECT message_id, role, created_at, payload_json
         FROM orchestration_v2_projection_messages
        WHERE thread_id = ?
          AND streaming = 0
        ORDER BY created_at ASC, message_id ASC`,
    );
    const collected: SerializedHistoryThread[] = [];
    for (const row of v2ThreadRows) {
      const threadId = typeof row.thread_id === "string" ? row.thread_id : null;
      if (!threadId) continue;
      const msgRows = v2MsgStmt.all(threadId) as Array<Record<string, unknown>>;
      const messages = parseV2HistoryMessages(msgRows, agentKeyById, fallbackIso);
      const thread = toV2HistoryThread(row, messages, fallbackIso);
      if (thread) collected.push(thread);
    }
    if (collected.length > 0) return collected;
  }

  // 3. Graceful fallback when only legacy OpenBot projection_threads exist (e.g., legacy test SQLite DB).
  return exportLegacyBotHistoryFromDb(channels, botId, agentKeyById, fallbackIso);
});

const exportLegacyBotHistoryFromDb = (
  channels: OpenBotChannels["Service"],
  botId: string,
  agentKeyById: ReadonlyMap<string, string>,
  fallbackIso: string,
): SerializedHistoryThread[] => {
  if (
    !tableExists(channels, "projection_threads") ||
    !tableExists(channels, "projection_thread_messages")
  ) {
    return [];
  }
  const db = channels.database.connection;
  const threads: SerializedHistoryThread[] = [];
  const hasAgentThreads = tableExists(channels, "projection_agent_threads");

  const threadRows = db
    .prepare(
      hasAgentThreads
        ? `SELECT t.thread_id, t.title, t.created_at, t.updated_at,
                  at.origin, at.title_source, at.archived_at
             FROM projection_threads AS t
             LEFT JOIN projection_agent_threads AS at ON at.thread_id = t.thread_id
            WHERE t.agent_id = ?
              AND t.thread_id NOT IN (SELECT thread_id FROM projection_channel_contexts)
            ORDER BY t.created_at ASC, t.thread_id ASC`
        : `SELECT t.thread_id, t.title, t.created_at, t.updated_at
             FROM projection_threads AS t
            WHERE t.agent_id = ?
              AND t.thread_id NOT IN (SELECT thread_id FROM projection_channel_contexts)
            ORDER BY t.created_at ASC, t.thread_id ASC`,
    )
    .all(botId);

  const msgStmt = db.prepare(
    `SELECT message_id, author, status, item_type, created_at, message_json
       FROM projection_thread_messages
      WHERE thread_id = ?
      ORDER BY ordinal ASC, created_at ASC, message_id ASC`,
  );

  for (const row of threadRows) {
    const threadId = typeof row.thread_id === "string" ? row.thread_id : null;
    if (!threadId) continue;
    const msgRows = msgStmt.all(threadId);
    const messages: SerializedHistoryMessage[] = [];
    for (const mrow of msgRows) {
      const rawJson = typeof mrow.message_json === "string" ? mrow.message_json : "";
      let parsedMsg: Record<string, unknown> | null = null;
      try {
        const decoded = parseJsonUnknown(rawJson);
        if (isRecord(decoded)) parsedMsg = decoded;
      } catch {
        parsedMsg = null;
      }
      const id =
        typeof mrow.message_id === "string" && mrow.message_id.length > 0
          ? mrow.message_id
          : typeof parsedMsg?.id === "string"
            ? parsedMsg.id
            : null;
      if (!id) continue;
      const text = typeof parsedMsg?.text === "string" ? parsedMsg.text : "";
      const createdAt =
        typeof mrow.created_at === "string"
          ? mrow.created_at
          : typeof parsedMsg?.createdAt === "string"
            ? parsedMsg.createdAt
            : fallbackIso;
      const rawSenderId =
        typeof parsedMsg?.senderAgentId === "string" ? parsedMsg.senderAgentId : undefined;
      const senderAgentKey = rawSenderId ? agentKeyById.get(rawSenderId) : undefined;
      const replyTo =
        typeof parsedMsg?.replyToMessageId === "string" || parsedMsg?.replyToMessageId === null
          ? parsedMsg.replyToMessageId
          : undefined;
      const reaction =
        typeof parsedMsg?.reaction === "string" && isMessageReaction(parsedMsg.reaction)
          ? parsedMsg.reaction
          : undefined;
      const itemType =
        typeof mrow.item_type === "string"
          ? mrow.item_type
          : typeof parsedMsg?.itemType === "string"
            ? parsedMsg.itemType
            : undefined;
      const source = normalizeSource(parsedMsg?.source);
      messages.push({
        id,
        author: normalizeAuthor(mrow.author ?? parsedMsg?.author),
        text,
        createdAt,
        status: normalizeStatus(mrow.status ?? parsedMsg?.status),
        ...(itemType !== undefined ? { itemType } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(senderAgentKey !== undefined ? { senderAgentKey } : {}),
        ...(replyTo !== undefined ? { replyToMessageId: replyTo } : {}),
        ...(reaction !== undefined ? { reaction } : {}),
      });
    }
    if (messages.length === 0) continue;
    const origin = row.origin === "agent" ? ("agent" as const) : ("user" as const);
    const titleSource =
      row.title_source === "auto" || row.title_source === "user" || row.title_source === "agent"
        ? row.title_source
        : ("auto" as const);
    threads.push({
      title: typeof row.title === "string" && row.title.trim() ? row.title : "Conversation",
      origin,
      titleSource,
      archived: typeof row.archived_at === "string" && row.archived_at.length > 0,
      createdAt: typeof row.created_at === "string" ? row.created_at : messages[0]!.createdAt,
      updatedAt:
        typeof row.updated_at === "string"
          ? row.updated_at
          : messages[messages.length - 1]!.createdAt,
      messages,
    });
  }

  // Also snapshot direct mailbox deliveries (channel_id IS NULL) if any exist and were not captured.
  if (tableExists(channels, "t3_mailbox_deliveries")) {
    const deliveryRows = db
      .prepare(
        "SELECT delivery_json FROM t3_mailbox_deliveries WHERE channel_id IS NULL AND agent_id = ? ORDER BY queue_order ASC, delivery_id ASC",
      )
      .all(botId);
    const mailboxMessages: SerializedHistoryMessage[] = [];
    for (const drow of deliveryRows) {
      if (typeof drow.delivery_json !== "string") continue;
      try {
        const parsed = parseJsonUnknown(drow.delivery_json);
        if (!isRecord(parsed) || !isRecord(parsed.context) || !isRecord(parsed.context.delivery)) {
          continue;
        }
        const del = parsed.context.delivery;
        if (typeof del.id !== "string" || typeof del.text !== "string") continue;
        const sender = isRecord(del.sender) ? del.sender : null;
        const senderAgentKey =
          sender?.kind === "agent" && typeof sender.agentId === "string"
            ? agentKeyById.get(sender.agentId)
            : undefined;
        const createdAt = typeof del.createdAt === "string" ? del.createdAt : fallbackIso;
        mailboxMessages.push({
          id: typeof del.messageId === "string" ? del.messageId : del.id,
          author: sender?.kind === "agent" ? "agent" : "user",
          text: del.text,
          createdAt,
          status: "completed",
          source:
            sender?.kind === "routine" ? "routine" : sender?.kind === "agent" ? "agent" : "user",
          ...(senderAgentKey !== undefined ? { senderAgentKey } : {}),
        });
      } catch {
        continue;
      }
    }
    if (mailboxMessages.length > 0) {
      threads.push({
        title: "Direct Mailbox History",
        origin: "user",
        titleSource: "auto",
        archived: false,
        createdAt: mailboxMessages[0]!.createdAt,
        updatedAt: mailboxMessages[mailboxMessages.length - 1]!.createdAt,
        messages: mailboxMessages,
      });
    }
  }

  return threads;
};

const exportSidebarLayout = (
  channels: OpenBotChannels["Service"],
  agentKeyById: ReadonlyMap<string, string>,
  channelKeyById: ReadonlyMap<string, string>,
): {
  readonly sidebarFolders: ReadonlyArray<ManifestSidebarFolder>;
  readonly sidebarOrder: ReadonlyArray<{
    readonly kind: "agent" | "channel";
    readonly key: string;
  }>;
} => {
  const layout = channels.sidebar.getSnapshot();
  const sectionNameById = new Map(layout.sections.map((section) => [section.id, section.name]));
  const sidebarFolders: ManifestSidebarFolder[] = layout.sections.map((section) => {
    const assignedIds = Object.entries(layout.agentAssignments)
      .filter(([, secId]) => secId === section.id)
      .map(([cid]) => cid);
    const parentName = section.parentId ? (sectionNameById.get(section.parentId) ?? null) : null;
    return {
      name: section.name,
      ...(parentName !== null ? { parentName } : {}),
      agentKeys: assignedIds
        .map((cid) => agentKeyById.get(cid))
        .filter((k): k is string => k !== undefined),
      channelKeys: assignedIds
        .map((cid) => channelKeyById.get(cid))
        .filter((k): k is string => k !== undefined),
    };
  });
  const sidebarOrder: Array<{ readonly kind: "agent" | "channel"; readonly key: string }> = [];
  for (const chatId of layout.agentOrder) {
    const agentKey = agentKeyById.get(chatId);
    if (agentKey) {
      sidebarOrder.push({ kind: "agent", key: agentKey });
      continue;
    }
    const channelKey = channelKeyById.get(chatId);
    if (channelKey) {
      sidebarOrder.push({ kind: "channel", key: channelKey });
    }
  }
  return { sidebarFolders, sidebarOrder };
};

const parseChannelMessagesFile = (
  bytes: Uint8Array | undefined,
  fallbackIso: string,
): SerializedChannelMessage[] => {
  if (!bytes) return [];
  try {
    const parsed = parseJsonUnknown(new TextDecoder().decode(bytes));
    if (!Array.isArray(parsed)) return [];
    const out: SerializedChannelMessage[] = [];
    for (const item of parsed) {
      if (!isRecord(item) || typeof item.id !== "string" || !item.id) continue;
      if (!isRecord(item.author) || !isRecord(item.message)) continue;
      const authorKind = item.author.kind;
      if (authorKind !== "member" && authorKind !== "agent" && authorKind !== "coordinator") {
        continue;
      }
      if (typeof item.author.id !== "string" || !item.author.id) continue;
      if (typeof item.author.name !== "string") continue;
      if (typeof item.message.text !== "string") continue;
      const createdAt =
        typeof item.message.createdAt === "string" && item.message.createdAt.length > 0
          ? item.message.createdAt
          : fallbackIso;
      const senderMember =
        isRecord(item.message.senderMember) &&
        typeof item.message.senderMember.id === "string" &&
        typeof item.message.senderMember.name === "string"
          ? { id: item.message.senderMember.id, name: item.message.senderMember.name }
          : undefined;
      const reactions = Array.isArray(item.message.reactions)
        ? (item.message.reactions as SerializedReaction[])
        : undefined;
      let pinned: SerializedPin | undefined;
      if (
        isRecord(item.pinned) &&
        typeof item.pinned.pinnedAt === "string" &&
        (item.pinned.pinnedByKind === "person" || item.pinned.pinnedByKind === "agent")
      ) {
        pinned = {
          pinnedAt: item.pinned.pinnedAt,
          pinnedByKind: item.pinned.pinnedByKind,
          pinnedById: typeof item.pinned.pinnedById === "string" ? item.pinned.pinnedById : null,
          pinnedByName:
            typeof item.pinned.pinnedByName === "string" ? item.pinned.pinnedByName : null,
        };
      }
      out.push({
        id: item.id,
        author: { kind: authorKind, id: item.author.id, name: item.author.name },
        superseded: item.superseded === true,
        message: {
          author: normalizeAuthor(item.message.author),
          text: item.message.text,
          createdAt,
          status: normalizeStatus(item.message.status),
          ...(typeof item.message.itemType === "string" ? { itemType: item.message.itemType } : {}),
          ...(normalizeSource(item.message.source) !== undefined
            ? { source: normalizeSource(item.message.source) }
            : {}),
          ...(typeof item.message.senderAgentKey === "string"
            ? { senderAgentKey: item.message.senderAgentKey }
            : {}),
          ...(senderMember !== undefined ? { senderMember } : {}),
          ...(typeof item.message.replyToMessageId === "string" ||
          item.message.replyToMessageId === null
            ? { replyToMessageId: item.message.replyToMessageId }
            : {}),
          ...(typeof item.message.reaction === "string" && isMessageReaction(item.message.reaction)
            ? { reaction: item.message.reaction }
            : {}),
          ...(reactions !== undefined ? { reactions } : {}),
          ...(Array.isArray(item.message.attachments)
            ? {
                attachments: item.message.attachments.filter(
                  (att): att is AttachmentSummary =>
                    isRecord(att) && typeof att.id === "string" && typeof att.name === "string",
                ),
              }
            : {}),
        },
        ...(pinned !== undefined ? { pinned } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
};

const parseHistoryMessageRecord = (
  rawMsg: unknown,
  fallbackIso: string,
): SerializedHistoryMessage | null => {
  if (!isRecord(rawMsg) || typeof rawMsg.id !== "string" || typeof rawMsg.text !== "string") {
    return null;
  }
  const createdAt =
    typeof rawMsg.createdAt === "string" && rawMsg.createdAt.length > 0
      ? rawMsg.createdAt
      : fallbackIso;
  const senderAgentKey =
    typeof rawMsg.senderAgentKey === "string"
      ? rawMsg.senderAgentKey
      : typeof rawMsg.senderAgentId === "string"
        ? rawMsg.senderAgentId
        : undefined;
  const attachments = Array.isArray(rawMsg.attachments)
    ? rawMsg.attachments.filter(
        (att): att is AttachmentSummary =>
          isRecord(att) && typeof att.id === "string" && typeof att.name === "string",
      )
    : undefined;
  return {
    id: rawMsg.id,
    author: normalizeAuthor(rawMsg.author),
    text: rawMsg.text,
    createdAt,
    status: normalizeStatus(rawMsg.status),
    ...(typeof rawMsg.itemType === "string" ? { itemType: rawMsg.itemType } : {}),
    ...(normalizeSource(rawMsg.source) !== undefined
      ? { source: normalizeSource(rawMsg.source) }
      : {}),
    ...(senderAgentKey !== undefined ? { senderAgentKey } : {}),
    ...(typeof rawMsg.replyToMessageId === "string" || rawMsg.replyToMessageId === null
      ? { replyToMessageId: rawMsg.replyToMessageId }
      : {}),
    ...(typeof rawMsg.reaction === "string" && isMessageReaction(rawMsg.reaction)
      ? { reaction: rawMsg.reaction }
      : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  };
};

interface ParsedHistoryArchive {
  readonly threads: SerializedHistoryThread[];
  readonly files: ReadonlyArray<{
    readonly id: string;
    readonly path: string;
    readonly name: string;
    readonly mimeType: string;
  }>;
}

const parseHistoryFromArchive = (
  historyPath: string,
  archiveFiles: Readonly<Record<string, Uint8Array>>,
  fallbackIso: string,
): ParsedHistoryArchive => {
  const bytes = archiveFiles[historyPath];
  if (!bytes) return { threads: [], files: [] };
  try {
    const parsed = parseJsonUnknown(new TextDecoder().decode(bytes));
    if (!isRecord(parsed) || !Array.isArray(parsed.threads)) {
      return { threads: [], files: [] };
    }
    const indexFiles: Array<{
      readonly id: string;
      readonly path: string;
      readonly name: string;
      readonly mimeType: string;
    }> = [];
    if (Array.isArray(parsed.files)) {
      for (const f of parsed.files) {
        if (
          isRecord(f) &&
          typeof f.id === "string" &&
          typeof f.path === "string" &&
          isSafeRelPath(f.path) &&
          typeof f.name === "string"
        ) {
          indexFiles.push({
            id: f.id,
            path: f.path,
            name: f.name,
            mimeType: typeof f.mimeType === "string" ? f.mimeType : "application/octet-stream",
          });
        }
      }
    }

    const threads: SerializedHistoryThread[] = [];
    for (const rawThread of parsed.threads) {
      if (!isRecord(rawThread)) continue;
      const messages: SerializedHistoryMessage[] = [];
      if (Array.isArray(rawThread.messages)) {
        for (const rawMsg of rawThread.messages) {
          const msg = parseHistoryMessageRecord(rawMsg, fallbackIso);
          if (msg) messages.push(msg);
        }
      } else if (Array.isArray(rawThread.parts)) {
        // Upstream OpenBot `history/index.json` stores paginated message chunks in `parts`.
        for (const partPath of rawThread.parts) {
          if (typeof partPath !== "string" || !isSafeRelPath(partPath)) continue;
          const partBytes = archiveFiles[partPath];
          if (!partBytes) continue;
          try {
            const decodedPart = parseJsonUnknown(new TextDecoder().decode(partBytes));
            if (!Array.isArray(decodedPart)) continue;
            for (const rawMsg of decodedPart) {
              const msg = parseHistoryMessageRecord(rawMsg, fallbackIso);
              if (msg) messages.push(msg);
            }
          } catch {
            continue;
          }
        }
      }
      if (messages.length === 0) continue;
      const origin = rawThread.origin === "agent" ? ("agent" as const) : ("user" as const);
      const titleSource =
        rawThread.titleSource === "auto" ||
        rawThread.titleSource === "user" ||
        rawThread.titleSource === "agent"
          ? rawThread.titleSource
          : ("auto" as const);
      threads.push({
        title:
          typeof rawThread.title === "string" && rawThread.title.trim()
            ? rawThread.title.trim()
            : "Imported conversation",
        origin,
        titleSource,
        archived: rawThread.archived === true,
        createdAt:
          typeof rawThread.createdAt === "string" ? rawThread.createdAt : messages[0]!.createdAt,
        updatedAt:
          typeof rawThread.updatedAt === "string"
            ? rawThread.updatedAt
            : messages[messages.length - 1]!.createdAt,
        messages,
      });
    }
    return { threads, files: indexFiles };
  } catch {
    return { threads: [], files: [] };
  }
};

const parseServerPreferencesFile = (
  bytes: Uint8Array | undefined,
): ExportedServerPreferences | null => {
  if (!bytes) return null;
  try {
    const parsed = parseJsonUnknown(new TextDecoder().decode(bytes));
    if (!isRecord(parsed)) return null;
    const sidebarFolders: ManifestSidebarFolder[] = [];
    if (Array.isArray(parsed.sidebarFolders)) {
      for (const item of parsed.sidebarFolders) {
        if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) continue;
        const agentKeys = Array.isArray(item.agentKeys)
          ? item.agentKeys.filter((k): k is string => typeof k === "string")
          : [];
        const channelKeys = Array.isArray(item.channelKeys)
          ? item.channelKeys.filter((k): k is string => typeof k === "string")
          : [];
        sidebarFolders.push({
          name: item.name.trim(),
          ...(typeof item.parentName === "string" && item.parentName.trim()
            ? { parentName: item.parentName.trim() }
            : {}),
          agentKeys,
          channelKeys,
        });
      }
    }
    const sidebarOrder: Array<{ readonly kind: "agent" | "channel"; readonly key: string }> = [];
    if (Array.isArray(parsed.sidebarOrder)) {
      for (const entry of parsed.sidebarOrder) {
        if (
          isRecord(entry) &&
          (entry.kind === "agent" || entry.kind === "channel") &&
          typeof entry.key === "string"
        ) {
          sidebarOrder.push({ kind: entry.kind, key: entry.key });
        }
      }
    }
    const skillLearningMode = isSkillLearningMode(parsed.openbotSkillLearning)
      ? parsed.openbotSkillLearning
      : isRecord(parsed.skillLearning) && isSkillLearningMode(parsed.skillLearning.mode)
        ? parsed.skillLearning.mode
        : undefined;
    const rawMemoryReview = isMemoryReviewInterval(parsed.openbotMemoryReviewInterval)
      ? parsed.openbotMemoryReviewInterval
      : isRecord(parsed.memoryReview) && isMemoryReviewInterval(parsed.memoryReview.every)
        ? parsed.memoryReview.every
        : isRecord(parsed.memoryReview) && isMemoryReviewInterval(parsed.memoryReview.interval)
          ? parsed.memoryReview.interval
          : undefined;
    const timezone =
      parsed.timezone === null || typeof parsed.timezone === "string" ? parsed.timezone : undefined;
    const personality =
      typeof parsed.personality === "string"
        ? parsed.personality
        : isRecord(parsed.personality) && typeof parsed.personality.text === "string"
          ? { text: parsed.personality.text }
          : undefined;
    const sharedInstructions =
      typeof parsed.sharedInstructions === "string"
        ? parsed.sharedInstructions
        : isRecord(parsed.sharedInstructions) && typeof parsed.sharedInstructions.text === "string"
          ? { text: parsed.sharedInstructions.text }
          : undefined;
    const busyMessageMode = isBusyMessageMode(parsed.busyMessageMode)
      ? parsed.busyMessageMode
      : isRecord(parsed.busyMessageMode) && isBusyMessageMode(parsed.busyMessageMode.mode)
        ? { mode: parsed.busyMessageMode.mode }
        : undefined;
    const memoryLimit =
      typeof parsed.memoryLimit === "number"
        ? parsed.memoryLimit
        : isRecord(parsed.memoryLimit) && typeof parsed.memoryLimit.limit === "number"
          ? { limit: parsed.memoryLimit.limit }
          : undefined;
    const browsingMemory =
      isRecord(parsed.browsingMemory) && typeof parsed.browsingMemory.enabled === "boolean"
        ? { enabled: parsed.browsingMemory.enabled }
        : undefined;
    const turnLimits = isRecord(parsed.turnLimits)
      ? {
          ...(typeof parsed.turnLimits.maxTurnsPerRun === "number" ||
          parsed.turnLimits.maxTurnsPerRun === null
            ? { maxTurnsPerRun: parsed.turnLimits.maxTurnsPerRun }
            : {}),
          ...(typeof parsed.turnLimits.maxAgents === "number" ||
          parsed.turnLimits.maxAgents === null
            ? { maxAgents: parsed.turnLimits.maxAgents }
            : {}),
          ...(typeof parsed.turnLimits.agentTaskLimit === "number" ||
          parsed.turnLimits.agentTaskLimit === null
            ? { agentTaskLimit: parsed.turnLimits.agentTaskLimit }
            : {}),
        }
      : undefined;

    const extraKeys = [
      "agentDefaults",
      "promptCacheTtl",
      "ownerNotificationLevel",
      "claudeUserSetup",
      "cacheExpiryCompaction",
      "backgroundCompaction",
      "promptSuggestions",
      "mediaApprovalCredits",
      "claudeCompactWindow",
      "contextCompactionSizes",
      "machineAlerts",
      "modelVisibility",
      "googleAppsUsage",
    ] as const;
    const nestedExtras = isRecord(parsed.extraPreferences) ? parsed.extraPreferences : null;
    const extraPreferences: Record<string, unknown> = {};
    for (const key of extraKeys) {
      if (key in parsed && parsed[key] !== undefined) {
        extraPreferences[key] = parsed[key];
      } else if (nestedExtras && key in nestedExtras && nestedExtras[key] !== undefined) {
        extraPreferences[key] = nestedExtras[key];
      }
    }

    return {
      ...(skillLearningMode !== undefined ? { openbotSkillLearning: skillLearningMode } : {}),
      ...(rawMemoryReview !== undefined ? { openbotMemoryReviewInterval: rawMemoryReview } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(personality !== undefined ? { personality } : {}),
      ...(sharedInstructions !== undefined ? { sharedInstructions } : {}),
      ...(busyMessageMode !== undefined ? { busyMessageMode } : {}),
      ...(memoryLimit !== undefined ? { memoryLimit } : {}),
      ...(browsingMemory !== undefined ? { browsingMemory } : {}),
      ...(turnLimits !== undefined && Object.keys(turnLimits).length > 0 ? { turnLimits } : {}),
      ...(Object.keys(extraPreferences).length > 0 ? { extraPreferences } : {}),
      ...(sidebarFolders.length > 0 ? { sidebarFolders } : {}),
      ...(sidebarOrder.length > 0 ? { sidebarOrder } : {}),
    };
  } catch {
    return null;
  }
};

const decodeRemoteApplied = (
  value: unknown,
): {
  readonly importedAgents: Array<{ readonly id: string; readonly name: string }>;
  readonly importedChannels: Array<{ readonly id: string; readonly name: string }>;
  readonly importedWorkflows: number;
  readonly importedChannelMessages?: number | undefined;
  readonly importedHistoryThreads?: number | undefined;
  readonly appliedServerPreferences?: boolean | undefined;
  readonly warnings: string[];
} | null => {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.importedAgents) || !Array.isArray(value.importedChannels)) return null;
  const importedAgents: Array<{ readonly id: string; readonly name: string }> = [];
  for (const item of value.importedAgents) {
    if (isRecord(item) && typeof item.id === "string" && typeof item.name === "string") {
      importedAgents.push({ id: item.id, name: item.name });
    }
  }
  const importedChannels: Array<{ readonly id: string; readonly name: string }> = [];
  for (const item of value.importedChannels) {
    if (isRecord(item) && typeof item.id === "string" && typeof item.name === "string") {
      importedChannels.push({ id: item.id, name: item.name });
    }
  }
  const importedWorkflows =
    typeof value.importedWorkflows === "number" && value.importedWorkflows >= 0
      ? Math.floor(value.importedWorkflows)
      : 0;
  const importedChannelMessages =
    typeof value.importedChannelMessages === "number" && value.importedChannelMessages >= 0
      ? Math.floor(value.importedChannelMessages)
      : undefined;
  const importedHistoryThreads =
    typeof value.importedHistoryThreads === "number" && value.importedHistoryThreads >= 0
      ? Math.floor(value.importedHistoryThreads)
      : undefined;
  const appliedServerPreferences =
    typeof value.appliedServerPreferences === "boolean"
      ? value.appliedServerPreferences
      : undefined;
  const warnings = Array.isArray(value.warnings)
    ? value.warnings.filter((w): w is string => typeof w === "string")
    : [];
  return {
    importedAgents,
    importedChannels,
    importedWorkflows,
    ...(importedChannelMessages !== undefined ? { importedChannelMessages } : {}),
    ...(importedHistoryThreads !== undefined ? { importedHistoryThreads } : {}),
    ...(appliedServerPreferences !== undefined ? { appliedServerPreferences } : {}),
    warnings,
  };
};

export const makeBotTransfer = Effect.fn("OpenBot.makeBotTransfer")(function* (
  channels: OpenBotChannels["Service"],
  actions: BotTransferActions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const serverSettingsOption = yield* Effect.serviceOption(ServerSettingsService);
  const sqlClientOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
  const lock = Semaphore.makeUnsafe(1);

  const exportsByToken = new Map<string, PendingExport>();
  const uploadsById = new Map<string, PendingUpload>();
  const previewsByToken = new Map<string, PendingPreview>();
  const stagingDir = path.join(config.stateDir, "openbot-transfer-staging");
  const persistedServerPrefsPath = path.join(config.stateDir, PERSISTED_SERVER_PREFERENCES_FILE);

  const cleanupOrphanedStaging = Effect.fn("OpenBot.transferCleanupOrphanedStaging")(function* () {
    const entries = yield* fs
      .readDirectory(stagingDir)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    for (const entry of entries) {
      yield* fs
        .remove(path.join(stagingDir, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
  });
  yield* cleanupOrphanedStaging();

  const readPersistedServerPrefs = Effect.fn("OpenBot.transferReadPersistedServerPrefs")(
    function* () {
      const raw = yield* fs
        .readFileString(persistedServerPrefsPath)
        .pipe(Effect.orElseSucceed(() => ""));
      if (!raw.trim()) return {} as Record<string, unknown>;
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(raw),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      return isRecord(parsed) ? { ...parsed } : ({} as Record<string, unknown>);
    },
  );

  const writePersistedServerPrefs = Effect.fn("OpenBot.transferWritePersistedServerPrefs")(
    function* (prefs: Readonly<Record<string, unknown>>) {
      yield* fs.makeDirectory(config.stateDir, { recursive: true }).pipe(Effect.ignore);
      yield* fs
        .writeFileString(persistedServerPrefsPath, `${encodeJsonUnknown(prefs)}\n`)
        .pipe(Effect.ignore);
    },
  );

  const ensureStagingDir = Effect.fn("OpenBot.transferEnsureStagingDir")(function* () {
    yield* fs
      .makeDirectory(stagingDir, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(() => failed("Could not prepare transfer staging directory.")));
  });

  const removeStagingFile = (filePath: string) =>
    fs.remove(filePath, { force: true }).pipe(Effect.ignore);

  const pruneExpiredStaging = Effect.fn("OpenBot.transferPruneExpired")(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const [token, entry] of exportsByToken) {
      if (entry.expiresAt <= nowMs) {
        exportsByToken.delete(token);
        yield* removeStagingFile(entry.filePath);
      }
    }
    for (const [uploadId, entry] of uploadsById) {
      if (entry.expiresAt <= nowMs) {
        uploadsById.delete(uploadId);
        yield* removeStagingFile(entry.filePath);
      }
    }
    for (const [token, entry] of previewsByToken) {
      if (entry.expiresAt <= nowMs) {
        previewsByToken.delete(token);
        yield* removeStagingFile(entry.filePath);
      }
    }
  });

  const readFileSlice = Effect.fn("OpenBot.transferReadSlice")(function* (
    filePath: string,
    start: number,
    length: number,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        if (length <= 0) return new Uint8Array(0);
        const handle = yield* fs
          .open(filePath, { flag: "r" })
          .pipe(Effect.mapError(() => failed("Could not open staged transfer archive.")));
        if (start > 0) {
          yield* handle
            .seek(BigInt(start), "start")
            .pipe(Effect.mapError(() => failed("Could not seek in staged transfer archive.")));
        }
        const buffer = new Uint8Array(length);
        let readTotal = 0;
        while (readTotal < length) {
          const count = Number(
            yield* handle
              .read(buffer.subarray(readTotal))
              .pipe(Effect.mapError(() => failed("Could not read staged transfer archive."))),
          );
          if (count <= 0) break;
          readTotal += count;
        }
        return readTotal < buffer.byteLength ? buffer.subarray(0, readTotal) : buffer;
      }),
    );
  });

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
        if (
          SKIP_WORKSPACE_REL_PREFIXES.some(
            (prefix) => rel === prefix || rel.startsWith(`${prefix}/`),
          )
        ) {
          continue;
        }
        // Use lstat (never stat) so symlinks are detected and skipped instead of exfiltrating host files.
        const info = yield* fs.lstat(full).pipe(Effect.orElseSucceed(() => null));
        if (!info || info.type === "SymbolicLink") continue;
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

    const rootInfo = yield* fs.lstat(rootDir).pipe(Effect.orElseSucceed(() => null));
    if (rootInfo && rootInfo.type === "Directory") {
      yield* visit(rootDir, "");
    }
    return { files: collected, totalBytes };
  });

  const restoreSidebarOrder = Effect.fn("OpenBot.transferRestoreSidebarOrder")(function* (
    order: ReadonlyArray<{ readonly kind: "agent" | "channel"; readonly key: string }>,
    createdAgentIdByKey: ReadonlyMap<string, string>,
    createdChannelIdByKey: ReadonlyMap<string, string>,
  ) {
    if (order.length === 0) return;
    const layout = channels.sidebar.getSnapshot();
    for (const item of order) {
      const chatId =
        item.kind === "agent"
          ? createdAgentIdByKey.get(item.key)
          : createdChannelIdByKey.get(item.key);
      if (!chatId) continue;
      const sectionId = layout.agentAssignments[chatId] ?? null;
      yield* channels.sidebar
        .mutate(
          { type: "move-agent", agentId: chatId, sectionId, beforeAgentId: null },
          channels.sidebarChatIds(),
        )
        .pipe(Effect.ignore);
    }
  });

  const restoreSidebarFolders = Effect.fn("OpenBot.transferRestoreSidebar")(function* (
    folders: ReadonlyArray<ManifestSidebarFolder>,
    createdAgentIdByKey: ReadonlyMap<string, string>,
    createdChannelIdByKey: ReadonlyMap<string, string>,
  ) {
    if (folders.length === 0) return;
    const sectionIdByName = new Map<string, string>();
    for (const existing of channels.sidebar.getSnapshot().sections) {
      sectionNameByKey(sectionIdByName, existing.name, existing.id);
    }

    // Create root folders first, then nested folders so parent lookups succeed.
    const ordered = [
      ...folders.filter((f) => !f.parentName),
      ...folders.filter((f) => Boolean(f.parentName)),
    ];

    for (const folder of ordered) {
      const normalized = folder.name.trim().toLowerCase();
      if (!normalized) continue;
      let sectionId = sectionIdByName.get(normalized);
      if (!sectionId) {
        const parentId = folder.parentName
          ? sectionIdByName.get(folder.parentName.trim().toLowerCase())
          : undefined;
        const nextLayout = yield* channels.sidebar
          .mutate(
            {
              type: "create",
              name: folder.name.trim(),
              ...(parentId ? { parentId } : {}),
            },
            channels.sidebarChatIds(),
          )
          .pipe(Effect.orElseSucceed(() => null));
        if (nextLayout) {
          const created = nextLayout.sections.find(
            (s) => s.name.trim().toLowerCase() === normalized,
          );
          if (created) {
            sectionId = created.id;
            sectionNameByKey(sectionIdByName, created.name, created.id);
          }
        }
      }
      if (!sectionId) continue;

      const chatIds: string[] = [];
      for (const agentKey of folder.agentKeys) {
        const botId = createdAgentIdByKey.get(agentKey);
        if (botId) chatIds.push(botId);
      }
      for (const channelKey of folder.channelKeys) {
        const channelId = createdChannelIdByKey.get(channelKey);
        if (channelId) chatIds.push(channelId);
      }
      for (const chatId of chatIds) {
        yield* channels.sidebar
          .mutate({ type: "assign", agentId: chatId, sectionId }, channels.sidebarChatIds())
          .pipe(Effect.ignore);
      }
    }
  });

  const buildExportArchive = Effect.fn("OpenBot.transferBuildArchive")(function* (
    input: {
      readonly agentIds: ReadonlyArray<string>;
      readonly includeFiles: boolean;
      readonly includeChannels: boolean;
      readonly includeChannelMessages?: boolean | undefined;
      readonly includeHistory?: boolean | undefined;
      readonly includeWorkflows: boolean;
      readonly includeSettings: boolean;
      readonly includeServerPreferences?: boolean | undefined;
    },
    viewer: BotTransferViewer,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const warnings: string[] = [];
    const selectedSet = new Set(input.agentIds);
    const allBots = channels.bots.all();
    const chosenBots =
      selectedSet.size > 0 ? allBots.filter((b) => selectedSet.has(b.id)) : allBots;

    const usedAgentKeys = new Set<string>();
    const agentKeyById = new Map<string, string>();
    for (const bot of chosenBots) {
      agentKeyById.set(bot.id, slugKey(bot.name, usedAgentKeys));
    }

    const archiveEntries: Record<string, Uint8Array> = {};
    const manifestAgents: Array<Record<string, unknown>> = [];
    const signedInProviders = new Set<string>();
    const routineKeyByAgentAndId = new Map<string, string>();

    for (const bot of chosenBots) {
      const key = agentKeyById.get(bot.id)!;
      const profile = channels.bots.profile(bot.id);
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
      const archivedMemories = channels.botMemories.listArchivedMemories(bot.id).map((m) => m.text);
      const usedRoutineKeys = new Set<string>();
      const allRoutineRecords = channels.agentRoutines.listRecords(bot.id);
      const routines: ManifestRoutine[] = [];
      const webhookRoutines: ManifestWebhookRoutine[] = [];
      for (const record of allRoutineRecords) {
        const rKey = slugKey(record.name, usedRoutineKeys);
        routineKeyByAgentAndId.set(`${bot.id}:${record.id}`, rKey);
        const routineRuns = channels.agentRoutines
          .listRuns(bot.id, record.id, 50, true)
          .map((run) => ({
            id: run.id,
            kind: run.kind,
            ...(run.source ? { source: run.source } : {}),
            scheduledFor: run.scheduledFor,
            routineName: run.routineName,
            instruction: run.instruction,
            status: run.status,
            error: run.error,
            createdAt: run.createdAt,
            updatedAt: run.updatedAt,
          }));
        if (record.trigger.kind === "schedule") {
          routines.push({
            key: rKey,
            name: record.name,
            instruction: record.instruction,
            active: record.active,
            timezone: record.timezone,
            schedule: record.trigger.schedule,
            ...(record.limitPolicy ? { limitPolicy: record.limitPolicy } : {}),
            ...(record.missedPolicy ? { missedPolicy: record.missedPolicy } : {}),
            ...(record.runIn ? { runIn: record.runIn } : {}),
            ...(record.checkScript ? { checkScript: record.checkScript } : {}),
            ...(routineRuns.length > 0 ? { runs: routineRuns } : {}),
          });
        } else {
          const safeTrigger = validateWebhookRoutineTrigger(record.trigger);
          if (safeTrigger) {
            webhookRoutines.push({
              key: rKey,
              name: record.name,
              instruction: record.instruction,
              active: record.active,
              timezone: record.timezone,
              eventType: safeTrigger.eventType,
              filters: safeTrigger.filters,
              trigger: safeTrigger,
              ...(record.limitPolicy ? { limitPolicy: record.limitPolicy } : {}),
              ...(record.missedPolicy ? { missedPolicy: record.missedPolicy } : {}),
              ...(record.runIn ? { runIn: record.runIn } : {}),
            });
          }
        }
      }

      let avatarArchivePath: string | null = null;
      const resolvedAvatar = resolvePicture(config.attachmentsDir, bot.avatarUrl);
      if (resolvedAvatar) {
        const avatarBytes = yield* fs
          .readFile(resolvedAvatar.path)
          .pipe(Effect.orElseSucceed(() => null as Uint8Array | null));
        if (
          avatarBytes &&
          avatarBytes.byteLength > 0 &&
          avatarBytes.byteLength <= MAX_SINGLE_FILE_BYTES
        ) {
          const ext = path.extname(resolvedAvatar.path) || ".png";
          avatarArchivePath = `agents/${key}/avatar${ext}`;
          archiveEntries[avatarArchivePath] = avatarBytes;
        }
      }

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

      let historyFile: string | null = null;
      let historyThreadCount = 0;
      if (input.includeHistory === true) {
        const historyThreads = yield* exportBotHistoryForArchive(
          channels,
          bot.id,
          bot.projectId,
          agentKeyById,
          nowIso,
          sqlClientOpt,
        );
        if (historyThreads.length > 0) {
          historyFile = `agents/${key}/history.json`;
          historyThreadCount = historyThreads.length;
          const payload: SerializedHistoryFile = { threads: historyThreads };
          archiveEntries[historyFile] = new TextEncoder().encode(encodeJsonUnknown(payload));
        }
      }

      const installedSkillItems = yield* channels.skills.market.listInstalled(bot.id).pipe(
        Effect.map((list) => list.filter((item) => item.origin === "local")),
        Effect.orElseSucceed(() => []),
      );
      const installedSkills: string[] = [];
      for (const item of installedSkillItems) {
        const slug = item.slug || item.skillId;
        if (!slug || !isSafeRelPath(slug)) continue;
        const skillFolder = `agents/${key}/skills/${slug}`;
        const bundleBytes = yield* channels.skills.library
          .bundle(item.skillId, item.installedVersion)
          .pipe(Effect.orElseSucceed(() => null));
        if (bundleBytes) {
          const unpacked = yield* Effect.try({
            try: () =>
              safeUnzipArchive(bundleBytes, {
                maxTotalBytes: MAX_SKILL_BUNDLE_DECOMPRESSED_BYTES,
                maxEntries: MAX_SKILL_BUNDLE_ENTRIES,
              }),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (unpacked) {
            let wroteAny = false;
            for (const [rel, fileBytes] of Object.entries(unpacked)) {
              if (!isSafeRelPath(rel)) continue;
              archiveEntries[`${skillFolder}/${rel}`] = fileBytes;
              wroteAny = true;
            }
            if (wroteAny) {
              installedSkills.push(skillFolder);
              continue;
            }
          }
        }
        installedSkills.push(slug);
      }

      const rawInstanceId = profile?.modelSelection?.instanceId;
      const providerId = rawInstanceId === "claudeAgent" ? "claude" : (rawInstanceId ?? "claude");
      signedInProviders.add(providerId);
      const modelId = profile?.modelSelection?.model ?? "default";
      const rawEffort = profile?.modelSelection?.options?.find(
        (opt) => opt.id === "reasoningEffort" || opt.id === "effort",
      )?.value;
      const effort = typeof rawEffort === "string" ? rawEffort : "medium";

      manifestAgents.push({
        key,
        name: bot.name,
        title: bot.title,
        description: instructions,
        instructions,
        avatarSeed: bot.avatarSeed ?? key,
        avatarHue: bot.avatarHue,
        avatar: avatarArchivePath,
        provider: providerId,
        model: modelId,
        reasoningEffort: isReasoningEffort(effort) ? effort : "medium",
        ...(profile?.modelSelection ? { modelSelection: profile.modelSelection } : {}),
        notifications: true,
        ...(bot.busyMessageMode ? { busyMessageMode: bot.busyMessageMode } : {}),
        ...(bot.taskLimit !== undefined && bot.taskLimit !== null
          ? { taskLimit: bot.taskLimit }
          : {}),
        ...(bot.access ? { access: bot.access } : {}),
        preferences: {
          ...(bot.access ? { access: bot.access } : {}),
          ...(bot.additionalFolders?.length ? { folderCount: bot.additionalFolders.length } : {}),
          ...(bot.backupModels ? { backupModels: bot.backupModels } : {}),
        },
        ...(bot.excludedFolders?.length ? { excludedFolders: [...bot.excludedFolders] } : {}),
        ...(bot.backupModels ? { backupModels: bot.backupModels } : {}),
        skills: installedSkills,
        files: filePrefix,
        filePrefix,
        fileCount,
        fileBytes,
        routines,
        ...(webhookRoutines.length > 0 ? { webhookRoutines } : {}),
        memories,
        ...(archivedMemories.length > 0 ? { archivedMemories } : {}),
        ...(historyFile !== null ? { history: historyFile, historyFile, historyThreadCount } : {}),
      });
    }

    const sharedSkills: ManifestSharedSkill[] = [];
    const localSkillsList = yield* channels.skills.library
      .list()
      .pipe(Effect.orElseSucceed(() => []));
    for (const skill of localSkillsList) {
      const slug = skill.slug || skill.id;
      if (!slug || !isSafeRelPath(slug)) continue;
      const bundleBytes = yield* channels.skills.library
        .bundle(skill.id, skill.version)
        .pipe(Effect.orElseSucceed(() => null));
      if (!bundleBytes) continue;
      const unpacked = yield* Effect.try({
        try: () =>
          safeUnzipArchive(bundleBytes, {
            maxTotalBytes: MAX_SKILL_BUNDLE_DECOMPRESSED_BYTES,
            maxEntries: MAX_SKILL_BUNDLE_ENTRIES,
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!unpacked) continue;
      const basePath = `${LIBRARY_FOLDER}/${slug}`;
      const relFiles: string[] = [];
      for (const [rel, fileBytes] of Object.entries(unpacked)) {
        if (!isSafeRelPath(rel)) continue;
        archiveEntries[`${basePath}/${rel}`] = fileBytes;
        relFiles.push(rel);
      }
      if (relFiles.length === 0) continue;
      sharedSkills.push({
        slug,
        name: skill.name,
        path: basePath,
        files: relFiles,
      });
    }

    let sharedFolder: typeof SHARED_FOLDER | null = null;
    if (input.includeFiles) {
      const sharedDir = path.join(config.stateDir, "openbot-shared");
      const walkedShared = yield* walkWorkspace(sharedDir);
      if (walkedShared.files.length > 0) {
        sharedFolder = SHARED_FOLDER;
        for (const file of walkedShared.files) {
          archiveEntries[`${SHARED_FOLDER}/${file.rel}`] = file.bytes;
        }
      }
    }

    const shouldExportChannelMessages =
      input.includeChannels && input.includeChannelMessages !== false;
    const usedChannelKeys = new Set<string>();
    const channelKeyById = new Map<string, string>();
    const manifestChannels: Array<Record<string, unknown>> = [];
    if (input.includeChannels) {
      for (const summary of channels.service.store.list(viewer.id || OPENBOT_LOCAL_MEMBER_ID)) {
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
        const usedChRoutineKeys = new Set<string>();
        const chRoutines: ManifestRoutine[] = [];
        const chWebhookRoutines: ManifestWebhookRoutine[] = [];
        for (const r of channels.routines.records.listRecords(channel.id)) {
          const rKey = slugKey(r.name, usedChRoutineKeys);
          const chRuns = channels.routines.listRuns(channel.id, r.id, 50).map((run) => ({
            id: run.id,
            kind: run.kind,
            ...(run.source ? { source: run.source } : {}),
            scheduledFor: run.scheduledFor,
            routineName: run.routineName,
            instruction: run.instruction,
            status: run.status,
            error: run.error,
            createdAt: run.createdAt,
            updatedAt: run.updatedAt,
          }));
          if (r.trigger.kind === "schedule") {
            chRoutines.push({
              key: rKey,
              name: r.name,
              instruction: r.instruction,
              active: r.active,
              timezone: r.timezone,
              schedule: r.trigger.schedule,
              ...(r.limitPolicy ? { limitPolicy: r.limitPolicy } : {}),
              ...(r.missedPolicy ? { missedPolicy: r.missedPolicy } : {}),
              ...(chRuns.length > 0 ? { runs: chRuns } : {}),
            });
          } else {
            const safeTrigger = validateWebhookRoutineTrigger(r.trigger);
            if (safeTrigger) {
              chWebhookRoutines.push({
                key: rKey,
                name: r.name,
                instruction: r.instruction,
                active: r.active,
                timezone: r.timezone,
                eventType: safeTrigger.eventType,
                filters: safeTrigger.filters,
                trigger: safeTrigger,
                ...(r.limitPolicy ? { limitPolicy: r.limitPolicy } : {}),
                ...(r.missedPolicy ? { missedPolicy: r.missedPolicy } : {}),
              });
            }
          }
        }

        let imageArchivePath: string | null = null;
        const resolvedImg = resolvePicture(config.attachmentsDir, channel.imageUrl);
        if (resolvedImg) {
          const imgBytes = yield* fs
            .readFile(resolvedImg.path)
            .pipe(Effect.orElseSucceed(() => null as Uint8Array | null));
          if (imgBytes && imgBytes.byteLength > 0 && imgBytes.byteLength <= MAX_SINGLE_FILE_BYTES) {
            const ext = path.extname(resolvedImg.path) || ".png";
            imageArchivePath = `channels/${key}/image${ext}`;
            archiveEntries[imageArchivePath] = imgBytes;
          }
        }

        let messagesFile: string | null = null;
        let messageCount = 0;
        const channelFiles: ManifestChannelFile[] = [];
        if (shouldExportChannelMessages) {
          const serializedMessages = exportChannelMessagesForArchive(
            channels,
            channel.id,
            agentKeyById,
          );
          if (serializedMessages.length > 0) {
            messagesFile = `channels/${key}/messages.json`;
            messageCount = serializedMessages.length;
            archiveEntries[messagesFile] = new TextEncoder().encode(
              encodeJsonUnknown(serializedMessages),
            );
          }
          const seenAttachmentIds = new Set<string>();
          for (const msg of channels.service.store.messages(channel.id)) {
            for (const att of msg.message.attachments ?? []) {
              if (seenAttachmentIds.has(att.id)) continue;
              seenAttachmentIds.add(att.id);
              const resolved = yield* channels.mailbox
                .resolveAttachment(att.id)
                .pipe(Effect.orElseSucceed(() => null));
              if (!resolved) continue;
              const bytes = yield* fs
                .readFile(resolved.path)
                .pipe(Effect.orElseSucceed(() => null as Uint8Array | null));
              if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_SINGLE_FILE_BYTES)
                continue;
              const safeName = path.basename(att.name || resolved.name || att.id);
              const archivePath = `channels/${key}/files/${att.id}-${safeName}`;
              if (!isSafeRelPath(archivePath)) continue;
              archiveEntries[archivePath] = bytes;
              channelFiles.push({
                id: att.id,
                name: att.name,
                mimeType: att.mimeType,
                size: bytes.byteLength,
                archivePath,
              });
            }
          }
        }

        manifestChannels.push({
          key,
          name: channel.name,
          title: channel.title,
          instructions: channel.instructions,
          members: memberKeys,
          memberKeys,
          lead: leadKey,
          leadKey,
          isolated: channel.isolated === true,
          ...(channel.icon ? { icon: channel.icon } : {}),
          image: imageArchivePath,
          archived: channel.archived === true,
          memories: chMemories,
          routines: chRoutines,
          ...(chWebhookRoutines.length > 0 ? { webhookRoutines: chWebhookRoutines } : {}),
          ...(messagesFile !== null
            ? { messages: [messagesFile], messagesFile, messageCount }
            : {}),
          ...(channelFiles.length > 0
            ? {
                files: channelFiles.map((cf) => ({
                  ...cf,
                  path: cf.archivePath,
                })),
              }
            : {}),
        });
      }
    }

    const manifestWorkflows: ManifestWorkflow[] = [];
    if (input.includeWorkflows) {
      const list = yield* channels.workflows.runtime.list().pipe(Effect.orElseSucceed(() => []));
      for (const summary of list.slice(0, 200)) {
        const detail = yield* channels.workflows.runtime
          .get(summary.id)
          .pipe(Effect.orElseSucceed(() => null));
        if (!detail) continue;
        if (detail.needsNewerApp) {
          warnings.push(
            `Skipped workflow "${detail.summary.title}" because it requires a newer app version.`,
          );
          continue;
        }
        const remapped = remapTransferWorkflowGraph(
          detail.graph,
          { agent: agentKeyById, channel: channelKeyById },
          true,
        );
        const format = workflowGraphFormat(detail.graph);
        manifestWorkflows.push({
          title: detail.summary.title.slice(0, 160),
          graph: remapped.graph,
          format,
          ...(remapped.unlinked ? { relink: true } : {}),
        });
      }
    }

    const sidebarSnapshot = exportSidebarLayout(channels, agentKeyById, channelKeyById);
    const routineFlows: ManifestRoutineFlow[] = [];
    const routineFlowPositions: ManifestRoutineFlowPosition[] = [];
    for (const bot of chosenBots) {
      const fromKey = agentKeyById.get(bot.id);
      if (!fromKey) continue;
      const canvas = yield* channels.flows.runtime
        .canvas(bot.id)
        .pipe(Effect.orElseSucceed(() => null));
      if (!canvas) continue;
      for (const link of canvas.links.filter((item) => item.fromAgentId === bot.id)) {
        const toKey = agentKeyById.get(link.toAgentId);
        const rKey = routineKeyByAgentAndId.get(`${bot.id}:${link.routineId}`);
        if (!toKey || !rKey) continue;
        routineFlows.push({
          routineKey: rKey,
          fromAgentKey: fromKey,
          toAgentKey: toKey,
          instruction: link.instruction,
        });
      }
      for (const pos of canvas.positions ?? []) {
        let mappedNodeKey: string | null = null;
        if (pos.nodeKey.startsWith("agent:")) {
          const targetKey = agentKeyById.get(pos.nodeKey.slice("agent:".length));
          if (targetKey) mappedNodeKey = `agent:${targetKey}`;
        } else if (pos.nodeKey.startsWith("routine:")) {
          const targetRoutineId = pos.nodeKey.slice("routine:".length);
          const rKey = routineKeyByAgentAndId.get(`${bot.id}:${targetRoutineId}`);
          if (rKey) mappedNodeKey = `routine:${rKey}`;
        }
        if (mappedNodeKey) {
          routineFlowPositions.push({
            agentKey: fromKey,
            nodeKey: mappedNodeKey,
            x: pos.x,
            y: pos.y,
          });
        }
      }
    }

    const exportedMcpServers: Array<Record<string, unknown>> = [];
    const clearedMcpServerNames = new Set<string>();
    let openbotSkillLearning: ExportedServerPreferences["openbotSkillLearning"];
    let openbotMemoryReviewInterval: ExportedServerPreferences["openbotMemoryReviewInterval"];
    let currentSettingsSnapshot: Effect.Success<
      ServerSettingsService["Service"]["getSettings"]
    > | null = null;
    if (Option.isSome(serverSettingsOption)) {
      const currentSettings = yield* serverSettingsOption.value.getSettings.pipe(
        Effect.orElseSucceed(() => null),
      );
      currentSettingsSnapshot = currentSettings;
      if (currentSettings) {
        openbotSkillLearning = currentSettings.openbotSkillLearning;
        openbotMemoryReviewInterval = currentSettings.openbotMemoryReviewInterval;
        if (input.includeSettings) {
          const redactVariableList = (list: unknown): unknown =>
            Array.isArray(list)
              ? list.map((item) => {
                  if (!isRecord(item) || typeof item.name !== "string") return item;
                  const value = typeof item.value === "string" ? item.value : "";
                  const isSensitive = item.sensitive === true || SENSITIVE_KEY_RE.test(item.name);
                  return {
                    ...item,
                    key: item.name,
                    // Export empty secret placeholders instead of literal "[REDACTED]" strings.
                    value: isSensitive ? "" : redactSecrets(value),
                    ...(isSensitive ? { sensitive: true } : {}),
                  };
                })
              : list;

          for (const [serverName, rawServer] of Object.entries(currentSettings.mcpServers ?? {})) {
            if (!isRecord(rawServer)) continue;
            const copy: Record<string, unknown> = {
              id: "",
              name: serverName,
              ...rawServer,
              enabled: false,
            };
            if (isRecord(copy.transport)) {
              const transportCopy: Record<string, unknown> = { ...copy.transport };
              if (typeof transportCopy.url === "string") {
                const redactedUrl = redactUrlCredentials(transportCopy.url);
                if (redactedUrl !== transportCopy.url) clearedMcpServerNames.add(serverName);
                transportCopy.url = redactedUrl;
                copy.url = redactedUrl;
              }
              if (typeof transportCopy.command === "string") {
                copy.command = transportCopy.command;
              }
              if (typeof transportCopy.cwd === "string") {
                copy.workingDirectory = transportCopy.cwd;
              }
              if (
                Array.isArray(transportCopy.args) &&
                transportCopy.args.every((a) => typeof a === "string")
              ) {
                const redactedArgs = redactMcpArgs(transportCopy.args as string[]);
                if (redactedArgs.cleared) clearedMcpServerNames.add(serverName);
                transportCopy.args = redactedArgs.args;
                copy.args = redactedArgs.args;
              }
              if (Array.isArray(transportCopy.env)) {
                const redactedEnv = redactVariableList(transportCopy.env);
                transportCopy.env = redactedEnv;
                copy.env = (transportCopy.env as Array<Record<string, unknown>>).map((item) => ({
                  key: typeof item.name === "string" ? item.name : "",
                  value: "",
                }));
              }
              if (Array.isArray(transportCopy.headers)) {
                const redactedHeaders = redactVariableList(transportCopy.headers);
                transportCopy.headers = redactedHeaders;
                copy.headers = (transportCopy.headers as Array<Record<string, unknown>>).map(
                  (item) => ({
                    key: typeof item.name === "string" ? item.name : "",
                    value: "",
                  }),
                );
              }
              if (isRecord(transportCopy.oauth) && isRecord(transportCopy.oauth.clientSecret)) {
                transportCopy.oauth = {
                  ...transportCopy.oauth,
                  clientSecret: {
                    ...transportCopy.oauth.clientSecret,
                    value: "",
                    sensitive: true,
                  },
                };
              }
              copy.transport = transportCopy;
            }
            if (typeof copy.url === "string") {
              const redactedUrl = redactUrlCredentials(copy.url);
              if (redactedUrl !== copy.url) clearedMcpServerNames.add(serverName);
              copy.url = redactedUrl;
            }
            if (Array.isArray(copy.args) && copy.args.every((a) => typeof a === "string")) {
              const redactedArgs = redactMcpArgs(copy.args as string[]);
              if (redactedArgs.cleared) clearedMcpServerNames.add(serverName);
              copy.args = redactedArgs.args;
            }
            if (isRecord(copy.env)) {
              copy.env = redactRecordValues(
                Object.fromEntries(
                  Object.entries(copy.env).filter(
                    (entry): entry is [string, string] => typeof entry[1] === "string",
                  ),
                ),
              );
            }
            if (isRecord(copy.headers)) {
              copy.headers = redactRecordValues(
                Object.fromEntries(
                  Object.entries(copy.headers).filter(
                    (entry): entry is [string, string] => typeof entry[1] === "string",
                  ),
                ),
              );
            }
            exportedMcpServers.push(copy);
          }
        }
      }
    }

    const sidebarSections = sidebarSnapshot.sidebarFolders.map((folder) => ({
      name: folder.name,
      agentKeys: [...folder.agentKeys],
      channelKeys: [...folder.channelKeys],
      ...(folder.parentName ? { parent: folder.parentName } : {}),
    }));

    const settingsBlock =
      input.includeSettings || manifestWorkflows.length > 0
        ? {
            mcpServers: input.includeSettings ? exportedMcpServers : [],
            customProviders: [],
            customAgents: [],
            sidebarSections: input.includeSettings ? sidebarSections : [],
            sidebarFolders: input.includeSettings ? sidebarSnapshot.sidebarFolders : [],
            routineFlows: input.includeSettings ? routineFlows : [],
            ...(input.includeSettings && clearedMcpServerNames.size > 0
              ? { cleared: [...clearedMcpServerNames] }
              : {}),
            ...(input.includeSettings && routineFlowPositions.length > 0
              ? { routineFlowPositions }
              : {}),
            ...(manifestWorkflows.length > 0 ? { workflows: manifestWorkflows } : {}),
          }
        : null;

    let serverPreferencesFile: string | null = null;
    let inlineServerPrefs: Record<string, unknown> | null = null;
    if (input.includeServerPreferences === true) {
      const policies = channels.adminPolicies.policies();
      const storedPrefs = yield* readPersistedServerPrefs();
      const cacheExpiryCompaction =
        currentSettingsSnapshot !== null
          ? globalIdleCompaction(currentSettingsSnapshot) === "beforeCacheExpires"
          : typeof storedPrefs.cacheExpiryCompaction === "boolean"
            ? storedPrefs.cacheExpiryCompaction
            : false;
      const backgroundCompaction =
        currentSettingsSnapshot !== null
          ? currentSettingsSnapshot.backgroundCompactionEnabled
          : channels.agentExtras.backgroundCompactionControl.get().enabled;
      const promptSuggestions =
        currentSettingsSnapshot !== null
          ? currentSettingsSnapshot.promptSuggestionsEnabled
          : channels.agentExtras.promptSuggestionsControl.get().enabled;
      const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
      const claudeInstanceConfig =
        currentSettingsSnapshot?.providerInstances?.[claudeInstanceId]?.config;
      const rawAutoCompact =
        isRecord(claudeInstanceConfig) && typeof claudeInstanceConfig.autoCompactWindow === "string"
          ? Number.parseInt(claudeInstanceConfig.autoCompactWindow.trim(), 10)
          : Number.NaN;
      const claudeCompactWindow =
        Number.isFinite(rawAutoCompact) && rawAutoCompact > 0
          ? rawAutoCompact
          : typeof storedPrefs.claudeCompactWindow === "number"
            ? storedPrefs.claudeCompactWindow
            : null;
      const modelVisibility: Array<{ readonly provider: string; readonly hidden: string[] }> = [];
      const providerPrefs = currentSettingsSnapshot?.providerModelPreferences;
      if (providerPrefs && isRecord(providerPrefs)) {
        for (const [provider, pref] of Object.entries(providerPrefs)) {
          if (isRecord(pref) && Array.isArray(pref.hiddenModels) && pref.hiddenModels.length > 0) {
            modelVisibility.push({
              provider,
              hidden: pref.hiddenModels.filter((m): m is string => typeof m === "string"),
            });
          }
        }
      } else if (Array.isArray(storedPrefs.modelVisibility)) {
        for (const entry of storedPrefs.modelVisibility) {
          if (
            isRecord(entry) &&
            typeof entry.provider === "string" &&
            Array.isArray(entry.hidden)
          ) {
            modelVisibility.push({
              provider: entry.provider,
              hidden: entry.hidden.filter((m): m is string => typeof m === "string"),
            });
          }
        }
      }
      const rawMachineAlerts = isRecord(storedPrefs.machineAlerts)
        ? { ...storedPrefs.machineAlerts, responsibleMemberId: null }
        : undefined;
      const googleAppsUsageSnap = channels.googleApps.usage();
      const googleAppsUsage = isRecord(storedPrefs.googleAppsUsage)
        ? {
            ...storedPrefs.googleAppsUsage,
            limitCredits: googleAppsUsageSnap.limitCredits,
          }
        : {
            month: googleAppsUsageSnap.month,
            paidCredits: googleAppsUsageSnap.paidCredits,
            limitCredits: googleAppsUsageSnap.limitCredits,
            stopped: googleAppsUsageSnap.stopped,
          };
      const ownerNotificationLevel =
        policies.notificationDefaults.mode === "muted"
          ? "none"
          : policies.notificationDefaults.mode;
      const serverPrefsPayload: Record<string, unknown> = {
        ...(openbotSkillLearning !== undefined
          ? { openbotSkillLearning, skillLearning: { mode: openbotSkillLearning } }
          : {}),
        ...(openbotMemoryReviewInterval !== undefined
          ? {
              openbotMemoryReviewInterval,
              memoryReview: { every: openbotMemoryReviewInterval },
            }
          : {}),
        timezone: policies.timezone,
        ...(policies.sharedPersonality
          ? { personality: { text: policies.sharedPersonality } }
          : {}),
        ...(policies.sharedInstructions
          ? { sharedInstructions: { text: policies.sharedInstructions } }
          : {}),
        ...(storedPrefs.busyMessageMode !== undefined
          ? { busyMessageMode: storedPrefs.busyMessageMode }
          : {}),
        ...(storedPrefs.agentDefaults !== undefined
          ? { agentDefaults: storedPrefs.agentDefaults }
          : {}),
        ...(policies.agentMemoryLimit != null
          ? { memoryLimit: { limit: policies.agentMemoryLimit } }
          : {}),
        ...(storedPrefs.promptCacheTtl !== undefined
          ? { promptCacheTtl: storedPrefs.promptCacheTtl }
          : {}),
        ...(viewer.admin ? { ownerNotificationLevel } : {}),
        browsingMemory: { enabled: policies.browsingMemoryEnabled },
        ...(typeof storedPrefs.claudeUserSetup === "boolean"
          ? { claudeUserSetup: storedPrefs.claudeUserSetup }
          : {}),
        cacheExpiryCompaction,
        backgroundCompaction,
        promptSuggestions,
        ...(storedPrefs.mediaApprovalCredits !== undefined
          ? { mediaApprovalCredits: storedPrefs.mediaApprovalCredits }
          : {}),
        claudeCompactWindow,
        ...(storedPrefs.contextCompactionSizes !== undefined
          ? { contextCompactionSizes: storedPrefs.contextCompactionSizes }
          : {}),
        ...(rawMachineAlerts !== undefined ? { machineAlerts: rawMachineAlerts } : {}),
        modelVisibility,
        turnLimits: {
          maxTurnsPerRun: policies.maxTurnsPerRun,
          maxAgents: policies.maxAgents,
          agentTaskLimit: policies.agentTaskLimit,
        },
        googleAppsUsage,
        sidebarFolders: sidebarSnapshot.sidebarFolders,
        sidebarOrder: sidebarSnapshot.sidebarOrder,
      };
      inlineServerPrefs = serverPrefsPayload;
      serverPreferencesFile = SERVER_PREFERENCES_NAME;
      archiveEntries[SERVER_PREFERENCES_NAME] = new TextEncoder().encode(
        encodeJsonUnknown(serverPrefsPayload),
      );
    }

    const transferManifestFile = {
      format: FORMAT_NAME,
      version: FORMAT_VERSION,
      source: { appVersion: "t3-code", exportedAt: nowIso },
      appVersion: "t3-code",
      exportedAt: nowIso,
      exporter: viewer.id || OPENBOT_LOCAL_MEMBER_ID,
      agents: manifestAgents,
      settings: settingsBlock,
      shared: sharedFolder,
      signedIn: [...signedInProviders],
      channels: manifestChannels,
      workflows: manifestWorkflows,
      ...(sharedSkills.length > 0 ? { sharedSkills } : {}),
      ...(inlineServerPrefs !== null ? { serverPreferences: inlineServerPrefs } : {}),
      ...(serverPreferencesFile !== null ? { serverPreferencesFile } : {}),
    };

    archiveEntries[MANIFEST_NAME] = new TextEncoder().encode(
      encodeJsonUnknown(transferManifestFile),
    );
    const zipped = yield* Effect.try({
      try: () => zipSync(archiveEntries, { level: 6 }),
      catch: () => failed("Could not compress OpenBot instance archive."),
    });

    if (zipped.byteLength > MAX_ARCHIVE_BYTES) {
      return yield* failed("Instance archive exceeds the 64 MiB limit.");
    }

    const stamp = nowIso.slice(0, 10);
    return {
      bytes: zipped,
      fileName: `openbot-transfer-${stamp}.zip`,
      warnings,
    };
  });

  const parseArchive = Effect.fn("OpenBot.transferParseArchive")(function* (bytes: Uint8Array) {
    if (bytes.byteLength > MAX_ARCHIVE_BYTES) {
      return yield* failed("Archive exceeds the 64 MiB transfer limit.");
    }
    const unzipped = yield* Effect.try({
      try: () => safeUnzipArchive(bytes),
      catch: (error) =>
        failed(
          error instanceof Error && error.message.includes("limit")
            ? error.message
            : "Could not read ZIP archive.",
        ),
    });
    const manifestRaw = unzipped[MANIFEST_NAME] ?? unzipped[LEGACY_MANIFEST_NAME];
    if (!manifestRaw) {
      return yield* failed(
        `Archive is missing ${MANIFEST_NAME} (or legacy ${LEGACY_MANIFEST_NAME}).`,
      );
    }
    const parsed = yield* Effect.try({
      try: () => parseJsonUnknown(new TextDecoder().decode(manifestRaw)) as Record<string, unknown>,
      catch: () => failed("Could not parse transfer manifest."),
    });
    if (parsed.format !== FORMAT_NAME || parsed.version !== FORMAT_VERSION) {
      return yield* failed("Unsupported OpenBot instance archive format.");
    }

    const sourceObj = isRecord(parsed.source) ? parsed.source : null;
    const appVersion =
      typeof sourceObj?.appVersion === "string"
        ? sourceObj.appVersion
        : typeof parsed.appVersion === "string"
          ? parsed.appVersion
          : "openbot";
    const exportedAt =
      typeof sourceObj?.exportedAt === "string"
        ? sourceObj.exportedAt
        : typeof parsed.exportedAt === "string"
          ? parsed.exportedAt
          : "";

    const rawAgents = Array.isArray(parsed.agents) ? parsed.agents : [];
    const agents: ManifestAgent[] = [];
    for (const raw of rawAgents) {
      if (!isRecord(raw) || typeof raw.key !== "string" || typeof raw.name !== "string") continue;
      const instructions =
        typeof raw.instructions === "string"
          ? raw.instructions
          : typeof raw.description === "string"
            ? raw.description
            : "";
      const filePrefix =
        typeof raw.filePrefix === "string"
          ? raw.filePrefix
          : typeof raw.files === "string"
            ? raw.files
            : null;
      const historyFile =
        typeof raw.historyFile === "string"
          ? raw.historyFile
          : typeof raw.history === "string"
            ? raw.history
            : null;
      let fileCount = typeof raw.fileCount === "number" ? raw.fileCount : 0;
      let fileBytes = typeof raw.fileBytes === "number" ? raw.fileBytes : 0;
      if (filePrefix && fileCount === 0) {
        const prefix = `${filePrefix}/`;
        for (const [entryName, entryBytes] of Object.entries(unzipped)) {
          if (entryName.startsWith(prefix)) {
            fileCount += 1;
            fileBytes += entryBytes.byteLength;
          }
        }
      }
      const memories: ManifestMemory[] = Array.isArray(raw.memories)
        ? raw.memories
            .filter((m): m is Record<string, unknown> => isRecord(m) && typeof m.text === "string")
            .map((m) => ({
              text: String(m.text),
              inclusion:
                m.inclusion === "essential" ? ("essential" as const) : ("searchable" as const),
            }))
        : [];
      const routines: ManifestRoutine[] = Array.isArray(raw.routines)
        ? raw.routines
            .filter(
              (r): r is Record<string, unknown> =>
                isRecord(r) && typeof r.name === "string" && typeof r.instruction === "string",
            )
            .map((r) => ({
              ...(typeof r.key === "string" ? { key: r.key } : {}),
              name: String(r.name),
              instruction: String(r.instruction),
              active: r.active !== false,
              timezone: typeof r.timezone === "string" ? r.timezone.trim() : "",
              schedule: r.schedule as RoutineSchedule,
              ...(r.limitPolicy === "wait" || r.limitPolicy === "skip"
                ? { limitPolicy: r.limitPolicy }
                : {}),
              ...(normalizeMissedPolicy(r.missedPolicy)
                ? { missedPolicy: normalizeMissedPolicy(r.missedPolicy) }
                : {}),
              ...(r.runIn === "chat" || r.runIn === "thread" ? { runIn: r.runIn } : {}),
              ...(typeof r.checkScript === "string" ? { checkScript: r.checkScript } : {}),
              ...(Array.isArray(r.runs) && r.runs.length > 0 ? { runs: r.runs } : {}),
            }))
        : [];
      const archivedMemories = Array.isArray(raw.archivedMemories)
        ? raw.archivedMemories.filter((m): m is string => typeof m === "string" && m.length > 0)
        : [];
      const prefsObj = isRecord(raw.preferences) ? raw.preferences : null;
      const rawAccess = raw.access ?? prefsObj?.access;
      const folderCount =
        typeof prefsObj?.folderCount === "number" && Number.isSafeInteger(prefsObj.folderCount)
          ? prefsObj.folderCount
          : undefined;
      const rawModelSelection =
        isRecord(raw.modelSelection) &&
        typeof raw.modelSelection.instanceId === "string" &&
        typeof raw.modelSelection.model === "string"
          ? (raw.modelSelection as unknown as ModelSelection)
          : undefined;
      const webhookRoutines: ManifestWebhookRoutine[] = Array.isArray(raw.webhookRoutines)
        ? raw.webhookRoutines.flatMap((r): ManifestWebhookRoutine[] => {
            if (!isRecord(r) || typeof r.name !== "string" || typeof r.instruction !== "string") {
              return [];
            }
            const validatedTrigger = validateWebhookRoutineTrigger(r.trigger, r);
            if (!validatedTrigger) return [];
            return [
              {
                ...(typeof r.key === "string" ? { key: r.key } : {}),
                name: String(r.name),
                instruction: String(r.instruction),
                active: r.active !== false,
                timezone: typeof r.timezone === "string" ? r.timezone.trim() : "",
                trigger: validatedTrigger,
                ...(r.limitPolicy === "wait" || r.limitPolicy === "skip"
                  ? { limitPolicy: r.limitPolicy }
                  : {}),
                ...(normalizeMissedPolicy(r.missedPolicy)
                  ? { missedPolicy: normalizeMissedPolicy(r.missedPolicy) }
                  : {}),
                ...(r.runIn === "chat" || r.runIn === "thread" ? { runIn: r.runIn } : {}),
              },
            ];
          })
        : [];

      const normalizedAccess =
        rawAccess === "workspace"
          ? ("workspace" as const)
          : rawAccess === "full" || rawAccess === "device"
            ? ("full" as const)
            : undefined;
      agents.push({
        key: raw.key,
        name: raw.name,
        title: typeof raw.title === "string" ? raw.title : "",
        instructions,
        ...(typeof raw.avatarSeed === "string" ? { avatarSeed: raw.avatarSeed } : {}),
        ...(raw.avatarHue === null || isAvatarHue(raw.avatarHue)
          ? { avatarHue: raw.avatarHue as OpenBotAvatarHue | null }
          : {}),
        ...(typeof raw.avatar === "string" ? { avatar: raw.avatar } : {}),
        ...(typeof raw.provider === "string" ? { provider: raw.provider } : {}),
        ...(typeof raw.model === "string" ? { model: raw.model } : {}),
        ...(typeof raw.reasoningEffort === "string"
          ? { reasoningEffort: raw.reasoningEffort }
          : {}),
        ...(rawModelSelection !== undefined ? { modelSelection: rawModelSelection } : {}),
        ...(typeof raw.notifications === "boolean" ? { notifications: raw.notifications } : {}),
        ...(isBusyMessageMode(raw.busyMessageMode) ? { busyMessageMode: raw.busyMessageMode } : {}),
        ...(isTaskLimit(raw.taskLimit) ? { taskLimit: raw.taskLimit } : {}),
        ...(normalizedAccess !== undefined ? { access: normalizedAccess } : {}),
        ...(folderCount !== undefined ? { folderCount } : {}),
        ...(Array.isArray(raw.additionalFolders)
          ? {
              additionalFolders: raw.additionalFolders.filter(
                (f): f is string => typeof f === "string" && f.length > 0,
              ),
            }
          : {}),
        ...(Array.isArray(raw.excludedFolders)
          ? {
              excludedFolders: raw.excludedFolders.filter(
                (f): f is string => typeof f === "string" && f.length > 0,
              ),
            }
          : {}),
        ...(isRecord(raw.backupModels)
          ? { backupModels: raw.backupModels as unknown as OpenBotBackupModels }
          : isRecord(prefsObj?.backupModels)
            ? { backupModels: prefsObj.backupModels as unknown as OpenBotBackupModels }
            : {}),
        ...(Array.isArray(raw.skills)
          ? { skills: raw.skills.filter((s): s is string => typeof s === "string" && s.length > 0) }
          : {}),
        memories,
        ...(archivedMemories.length > 0 ? { archivedMemories } : {}),
        routines,
        ...(webhookRoutines.length > 0 ? { webhookRoutines } : {}),
        filePrefix,
        fileCount,
        fileBytes,
        ...(historyFile !== null ? { historyFile } : {}),
        ...(typeof raw.historyThreadCount === "number"
          ? { historyThreadCount: raw.historyThreadCount }
          : {}),
      });
    }

    const rawChannels = Array.isArray(parsed.channels) ? parsed.channels : [];
    const channelsList: ManifestChannel[] = [];
    for (const raw of rawChannels) {
      if (!isRecord(raw) || typeof raw.key !== "string" || typeof raw.name !== "string") continue;
      const memberKeys = Array.isArray(raw.memberKeys)
        ? raw.memberKeys.filter((k): k is string => typeof k === "string")
        : Array.isArray(raw.members)
          ? raw.members.filter((k): k is string => typeof k === "string")
          : [];
      const leadKey =
        typeof raw.leadKey === "string"
          ? raw.leadKey
          : typeof raw.lead === "string"
            ? raw.lead
            : null;
      const messagesFiles: string[] = Array.isArray(raw.messages)
        ? raw.messages.filter((p): p is string => typeof p === "string" && p.length > 0)
        : typeof raw.messagesFile === "string" && raw.messagesFile.length > 0
          ? [raw.messagesFile]
          : typeof raw.messages === "string" && raw.messages.length > 0
            ? [raw.messages]
            : [];
      const messagesFile = messagesFiles[0] ?? null;
      const routines: ManifestRoutine[] = Array.isArray(raw.routines)
        ? raw.routines
            .filter(
              (r): r is Record<string, unknown> =>
                isRecord(r) && typeof r.name === "string" && typeof r.instruction === "string",
            )
            .map((r) => ({
              ...(typeof r.key === "string" ? { key: r.key } : {}),
              name: String(r.name),
              instruction: String(r.instruction),
              active: r.active !== false,
              timezone: typeof r.timezone === "string" ? r.timezone.trim() : "",
              schedule: r.schedule as RoutineSchedule,
              ...(r.limitPolicy === "wait" || r.limitPolicy === "skip"
                ? { limitPolicy: r.limitPolicy }
                : {}),
              ...(normalizeMissedPolicy(r.missedPolicy)
                ? { missedPolicy: normalizeMissedPolicy(r.missedPolicy) }
                : {}),
              ...(Array.isArray(r.runs) && r.runs.length > 0 ? { runs: r.runs } : {}),
            }))
        : [];
      const webhookRoutines: ManifestWebhookRoutine[] = Array.isArray(raw.webhookRoutines)
        ? raw.webhookRoutines.flatMap((r): ManifestWebhookRoutine[] => {
            if (!isRecord(r) || typeof r.name !== "string" || typeof r.instruction !== "string") {
              return [];
            }
            const validatedTrigger = validateWebhookRoutineTrigger(r.trigger, r);
            if (!validatedTrigger) return [];
            return [
              {
                ...(typeof r.key === "string" ? { key: r.key } : {}),
                name: String(r.name),
                instruction: String(r.instruction),
                active: r.active !== false,
                timezone: typeof r.timezone === "string" ? r.timezone.trim() : "",
                trigger: validatedTrigger,
                ...(r.limitPolicy === "wait" || r.limitPolicy === "skip"
                  ? { limitPolicy: r.limitPolicy }
                  : {}),
                ...(normalizeMissedPolicy(r.missedPolicy)
                  ? { missedPolicy: normalizeMissedPolicy(r.missedPolicy) }
                  : {}),
              },
            ];
          })
        : [];
      const files: ManifestChannelFile[] = Array.isArray(raw.files)
        ? raw.files
            .filter(
              (f): f is Record<string, unknown> =>
                isRecord(f) &&
                typeof f.id === "string" &&
                typeof f.name === "string" &&
                (typeof f.archivePath === "string" || typeof f.path === "string"),
            )
            .map((f) => ({
              id: String(f.id),
              name: String(f.name),
              mimeType: typeof f.mimeType === "string" ? f.mimeType : "application/octet-stream",
              size: typeof f.size === "number" ? f.size : 0,
              archivePath: String(
                typeof f.archivePath === "string" ? f.archivePath : (f.path as string),
              ),
            }))
        : [];

      channelsList.push({
        key: raw.key,
        name: raw.name,
        title: typeof raw.title === "string" ? raw.title : "",
        instructions: typeof raw.instructions === "string" ? raw.instructions : "",
        memberKeys,
        leadKey,
        ...(typeof raw.isolated === "boolean" ? { isolated: raw.isolated } : {}),
        ...(Array.isArray(raw.folders)
          ? {
              folders: raw.folders.filter(
                (f): f is string => typeof f === "string" && f.length > 0,
              ),
            }
          : {}),
        ...(raw.icon !== undefined ? { icon: raw.icon } : {}),
        ...(typeof raw.image === "string" ? { image: raw.image } : {}),
        ...(typeof raw.archived === "boolean" ? { archived: raw.archived } : {}),
        memories: Array.isArray(raw.memories)
          ? raw.memories.filter((m): m is string => typeof m === "string")
          : [],
        routines,
        ...(webhookRoutines.length > 0 ? { webhookRoutines } : {}),
        ...(messagesFile !== null ? { messagesFile } : {}),
        ...(messagesFiles.length > 0 ? { messagesFiles } : {}),
        ...(typeof raw.messageCount === "number" ? { messageCount: raw.messageCount } : {}),
        ...(files.length > 0 ? { files } : {}),
      });
    }

    const rawSettings = isRecord(parsed.settings) ? parsed.settings : null;
    const rawWorkflows = Array.isArray(parsed.workflows)
      ? parsed.workflows
      : Array.isArray(rawSettings?.workflows)
        ? rawSettings.workflows
        : [];
    const workflows: ManifestWorkflow[] = rawWorkflows
      .filter((w): w is Record<string, unknown> => isRecord(w) && typeof w.title === "string")
      .map((w) => ({
        title: String(w.title),
        graph: w.graph,
        ...(typeof w.format === "number" ? { format: w.format } : {}),
        ...(w.relink === true ? { relink: true } : {}),
      }));

    const parseSidebarList = (list: unknown): ManifestSidebarFolder[] => {
      if (!Array.isArray(list)) return [];
      return list
        .filter(
          (item): item is Record<string, unknown> =>
            isRecord(item) && typeof item.name === "string",
        )
        .map((item) => ({
          name: String(item.name),
          parentName:
            typeof item.parentName === "string"
              ? item.parentName
              : typeof item.parent === "string"
                ? item.parent
                : null,
          agentKeys: Array.isArray(item.agentKeys)
            ? item.agentKeys.filter((k): k is string => typeof k === "string")
            : [],
          channelKeys: Array.isArray(item.channelKeys)
            ? item.channelKeys.filter((k): k is string => typeof k === "string")
            : [],
        }));
    };

    const sidebarFolders = rawSettings
      ? parseSidebarList(rawSettings.sidebarFolders ?? rawSettings.sidebarSections)
      : [];
    const mcpServers =
      rawSettings && Array.isArray(rawSettings.mcpServers)
        ? rawSettings.mcpServers.filter(isRecord)
        : [];
    const routineFlows: ManifestRoutineFlow[] =
      rawSettings && Array.isArray(rawSettings.routineFlows)
        ? rawSettings.routineFlows
            .filter(
              (f): f is Record<string, unknown> =>
                isRecord(f) &&
                typeof f.routineKey === "string" &&
                typeof f.fromAgentKey === "string" &&
                typeof f.toAgentKey === "string",
            )
            .map((f) => ({
              routineKey: String(f.routineKey),
              fromAgentKey: String(f.fromAgentKey),
              toAgentKey: String(f.toAgentKey),
              instruction: typeof f.instruction === "string" ? f.instruction : "",
            }))
        : [];

    const routineFlowPositions: ManifestRoutineFlowPosition[] =
      rawSettings && Array.isArray(rawSettings.routineFlowPositions)
        ? rawSettings.routineFlowPositions
            .filter(
              (p): p is Record<string, unknown> =>
                isRecord(p) &&
                typeof p.agentKey === "string" &&
                typeof p.nodeKey === "string" &&
                typeof p.x === "number" &&
                Number.isFinite(p.x) &&
                typeof p.y === "number" &&
                Number.isFinite(p.y),
            )
            .map((p) => ({
              agentKey: String(p.agentKey),
              nodeKey: String(p.nodeKey),
              x: Number(p.x),
              y: Number(p.y),
            }))
        : [];

    const sharedSkills: ManifestSharedSkill[] = Array.isArray(parsed.sharedSkills)
      ? parsed.sharedSkills
          .filter(
            (s): s is Record<string, unknown> =>
              isRecord(s) &&
              typeof s.slug === "string" &&
              typeof s.name === "string" &&
              typeof s.path === "string",
          )
          .map((s) => ({
            slug: String(s.slug),
            name: String(s.name),
            path: String(s.path),
            files: Array.isArray(s.files)
              ? s.files.filter((f): f is string => typeof f === "string")
              : [],
          }))
      : [];

    const inlineServerPrefs = isRecord(parsed.serverPreferences)
      ? parseServerPreferencesFile(
          new TextEncoder().encode(encodeJsonUnknown(parsed.serverPreferences)),
        )
      : null;

    const manifest: InstanceManifest = {
      format: FORMAT_NAME,
      version: FORMAT_VERSION,
      appVersion,
      exportedAt,
      exporter: typeof parsed.exporter === "string" ? parsed.exporter : null,
      agents,
      channels: channelsList,
      workflows,
      shared: typeof parsed.shared === "string" ? parsed.shared : null,
      ...(sharedSkills.length > 0 ? { sharedSkills } : {}),
      settings: rawSettings
        ? {
            sidebarFolders,
            ...(mcpServers.length > 0 ? { mcpServers } : {}),
            ...(routineFlows.length > 0 ? { routineFlows } : {}),
            ...(routineFlowPositions.length > 0 ? { routineFlowPositions } : {}),
          }
        : null,
      ...(inlineServerPrefs !== null ? { serverPreferences: inlineServerPrefs } : {}),
      serverPreferencesFile:
        typeof parsed.serverPreferencesFile === "string" ? parsed.serverPreferencesFile : null,
    };
    return { manifest, files: unzipped };
  });

  const applyArchive = Effect.fn("OpenBot.transferApplyArchive")(function* (
    manifest: InstanceManifest,
    files: Record<string, Uint8Array>,
    input: {
      readonly agentKeys: ReadonlyArray<string>;
      readonly channelKeys: ReadonlyArray<string>;
      readonly includeChannelMessages: boolean;
      readonly includeHistory: boolean;
      readonly includeWorkflows: boolean;
      readonly includeSettings: boolean;
      readonly includeServerPreferences: boolean;
      readonly timezone: string;
    },
    viewer: BotTransferViewer,
  ): Effect.fn.Return<AppliedResult, OpenBotBotError> {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const selectedAgentKeys = new Set(input.agentKeys);
    const selectedChannelKeys = new Set(input.channelKeys);
    const importedAgents: Array<{ id: string; name: string }> = [];
    const importedChannels: Array<{ id: string; name: string }> = [];
    const skipped: Array<{ key: string; name: string; reason: string }> = [];
    const warnings: string[] = [];
    const createdAgentIdByKey = new Map<string, string>();
    const createdBotByKey = new Map<string, { readonly id: string; readonly projectId: string }>();
    const createdChannelIdByKey = new Map<string, string>();
    const createdRoutineIdByAgentAndKey = new Map<string, string>();
    const savePicture = writePicture(config.attachmentsDir);
    let importedWorkflows = 0;
    let importedChannelMessages = 0;
    let importedHistoryThreads = 0;
    let appliedServerPreferences = false;

    // Restore shared skills before installing per-bot skills.
    const sharedSkillByRef = new Map<string, { readonly id: string; readonly version: number }>();
    const existingSkills = yield* channels.skills.library
      .list()
      .pipe(Effect.orElseSucceed(() => []));
    for (const item of existingSkills) {
      const ref = { id: item.id, version: item.version };
      if (item.slug) sharedSkillByRef.set(item.slug, ref);
      sharedSkillByRef.set(item.id, ref);
    }
    for (const sharedSkill of manifest.sharedSkills ?? []) {
      if (sharedSkillByRef.has(sharedSkill.slug)) continue;
      if (!isSafeRelPath(sharedSkill.path)) continue;
      const prefix = `${sharedSkill.path.replace(/\/+$/u, "")}/`;
      const bundleEntries: Record<string, Uint8Array> = {};
      let legacyRawBundle: Uint8Array | null = null;
      for (const [entryName, entryBytes] of Object.entries(files)) {
        if (!entryName.startsWith(prefix)) continue;
        const rel = entryName.slice(prefix.length);
        if (!isSafeRelPath(rel)) continue;
        // Support legacy exports that inadvertently archived raw revisions/vN/bundle.zip files.
        if (rel.endsWith("/bundle.zip") || rel === "bundle.zip") {
          legacyRawBundle = entryBytes;
          continue;
        }
        bundleEntries[rel] = entryBytes;
      }
      const bundled =
        Object.keys(bundleEntries).length > 0 && "SKILL.md" in bundleEntries
          ? yield* Effect.try({
              try: () => zipSync(bundleEntries, { level: 6 }),
              catch: () => null,
            }).pipe(Effect.orElseSucceed(() => null))
          : legacyRawBundle
            ? legacyRawBundle
            : Object.keys(bundleEntries).length > 0
              ? yield* Effect.try({
                  try: () => zipSync(bundleEntries, { level: 6 }),
                  catch: () => null,
                }).pipe(Effect.orElseSucceed(() => null))
              : null;
      if (!bundled) continue;
      const createdSkill = yield* channels.skills.library
        .createFromBundle(bundled)
        .pipe(Effect.orElseSucceed(() => null));
      if (createdSkill) {
        const ref = { id: createdSkill.id, version: createdSkill.version };
        sharedSkillByRef.set(sharedSkill.slug, ref);
        sharedSkillByRef.set(createdSkill.id, ref);
        if (createdSkill.slug) sharedSkillByRef.set(createdSkill.slug, ref);
      }
    }

    // Restore shared folder files if present (rejecting symlinks on any path segment or target).
    if (manifest.shared && isSafeRelPath(manifest.shared)) {
      const sharedPrefix = `${manifest.shared.replace(/\/+$/u, "")}/`;
      const sharedTargetRoot = path.join(config.stateDir, "openbot-shared");
      for (const [entryName, entryBytes] of Object.entries(files)) {
        if (!entryName.startsWith(sharedPrefix)) continue;
        const rel = entryName.slice(sharedPrefix.length);
        if (!isSafeRelPath(rel)) continue;
        const ok = yield* Effect.promise(() =>
          writeTransferFileSafely(sharedTargetRoot, rel, entryBytes),
        );
        if (!ok) {
          warnings.push(`Skipped unsafe or symlinked shared file: ${entryName}`);
        }
      }
    }

    for (const agent of manifest.agents) {
      if (!selectedAgentKeys.has(agent.key)) continue;
      let modelSelection: ModelSelection | undefined = agent.modelSelection;
      if (!modelSelection && agent.provider && agent.model && agent.model !== "default") {
        const instanceId = agent.provider === "claude" ? "claudeAgent" : agent.provider;
        modelSelection = {
          instanceId: instanceId as ModelSelection["instanceId"],
          model: agent.model,
          ...(agent.reasoningEffort
            ? {
                options: [{ id: "reasoningEffort", value: agent.reasoningEffort }],
              }
            : {}),
        } as unknown as ModelSelection;
      }
      const created = yield* actions
        .create({
          name: agent.name,
          title: agent.title,
          ...(modelSelection !== undefined ? { modelSelection } : {}),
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
      const botProjectId = channels.bots.get(bot.id)?.projectId ?? "";
      createdBotByKey.set(agent.key, { id: bot.id, projectId: botProjectId });
      importedAgents.push({ id: bot.id, name: bot.name });

      // Restore avatar image and safe extended bot metadata.
      // Security: never elevate access to "full" and never blindly import raw host additionalFolders paths.
      let restoredAvatarUrl: string | undefined;
      if (agent.avatar && isSafeRelPath(agent.avatar) && files[agent.avatar]) {
        const avatarBytes = files[agent.avatar]!;
        const ext = path.extname(agent.avatar).toLowerCase();
        const mimeType =
          ext === ".jpg" || ext === ".jpeg"
            ? ("image/jpeg" as const)
            : ext === ".webp"
              ? ("image/webp" as const)
              : ("image/png" as const);
        const savedAvatar = yield* savePicture(`bot-${bot.id}`, {
          bytes: avatarBytes,
          mimeType,
        }).pipe(Effect.orElseSucceed(() => null));
        if (savedAvatar) restoredAvatarUrl = savedAvatar.url;
      }
      if (agent.access === "full") {
        warnings.push(
          `Kept workspace-only access for "${bot.name}"; re-enable full access manually if needed.`,
        );
      }
      const rawFolderCount = agent.folderCount ?? agent.additionalFolders?.length ?? 0;
      if (rawFolderCount > 0) {
        warnings.push(
          `Skipped ${rawFolderCount} extra folder(s) for "${bot.name}"; re-attach local folders manually on this host.`,
        );
      }
      const existingBot = channels.bots.get(bot.id);
      if (existingBot) {
        channels.bots.upsert({
          ...existingBot,
          ...(restoredAvatarUrl !== undefined ? { avatarUrl: restoredAvatarUrl } : {}),
          ...(agent.avatarHue !== undefined ? { avatarHue: agent.avatarHue } : {}),
          ...(agent.avatarSeed !== undefined ? { avatarSeed: agent.avatarSeed } : {}),
          ...(agent.busyMessageMode !== undefined
            ? { busyMessageMode: agent.busyMessageMode }
            : {}),
          ...(agent.taskLimit !== undefined ? { taskLimit: agent.taskLimit } : {}),
          ...(agent.access === "workspace" ? { access: "workspace" as const } : {}),
          ...(agent.excludedFolders !== undefined
            ? { excludedFolders: [...agent.excludedFolders] }
            : {}),
          ...(agent.backupModels !== undefined ? { backupModels: agent.backupModels } : {}),
        });
      }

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
        for (const [entryName, bytes] of Object.entries(files)) {
          if (!entryName.startsWith(prefix)) continue;
          const rel = entryName.slice(prefix.length);
          if (!isSafeRelPath(rel)) {
            warnings.push(`Skipped unsafe path: ${entryName}`);
            continue;
          }
          const ok = yield* Effect.promise(() =>
            writeTransferFileSafely(bot.workspacePath, rel, bytes),
          );
          if (!ok) {
            warnings.push(`Skipped unsafe or symlinked workspace file: ${entryName}`);
          }
        }
      }

      for (const skillRef of agent.skills ?? []) {
        const cleanRef = skillRef.replace(/\/+$/u, "");
        const slugFallback = cleanRef.includes("/")
          ? (cleanRef.split("/").at(-1) ?? cleanRef)
          : cleanRef;
        let resolvedSkill = sharedSkillByRef.get(cleanRef) ?? sharedSkillByRef.get(slugFallback);
        // Support upstream OpenBot per-agent archived skill folder (`agents/<key>/skills/<slug>/<files>`).
        if (!resolvedSkill && isSafeRelPath(cleanRef)) {
          const folderPrefix = `${cleanRef}/`;
          const folderEntries: Record<string, Uint8Array> = {};
          for (const [entryName, entryBytes] of Object.entries(files)) {
            if (!entryName.startsWith(folderPrefix)) continue;
            const rel = entryName.slice(folderPrefix.length);
            if (!isSafeRelPath(rel)) continue;
            folderEntries[rel] = entryBytes;
          }
          if (Object.keys(folderEntries).length > 0 && "SKILL.md" in folderEntries) {
            const packed = yield* Effect.try({
              try: () => zipSync(folderEntries, { level: 6 }),
              catch: () => null,
            }).pipe(Effect.orElseSucceed(() => null));
            if (packed) {
              const createdSkill = yield* channels.skills.library
                .createFromBundle(packed)
                .pipe(Effect.orElseSucceed(() => null));
              if (createdSkill) {
                resolvedSkill = { id: createdSkill.id, version: createdSkill.version };
                sharedSkillByRef.set(cleanRef, resolvedSkill);
                sharedSkillByRef.set(slugFallback, resolvedSkill);
                sharedSkillByRef.set(createdSkill.id, resolvedSkill);
                if (createdSkill.slug) sharedSkillByRef.set(createdSkill.slug, resolvedSkill);
              }
            }
          }
        }
        // Also support single archived skill zip paths (`agents/<key>/skills/<slug>.zip`).
        if (!resolvedSkill && isSafeRelPath(cleanRef) && files[cleanRef]) {
          const createdSkill = yield* channels.skills.library
            .createFromBundle(files[cleanRef]!)
            .pipe(Effect.orElseSucceed(() => null));
          if (createdSkill) {
            resolvedSkill = { id: createdSkill.id, version: createdSkill.version };
            sharedSkillByRef.set(cleanRef, resolvedSkill);
            sharedSkillByRef.set(createdSkill.id, resolvedSkill);
            if (createdSkill.slug) sharedSkillByRef.set(createdSkill.slug, resolvedSkill);
          }
        }
        if (!resolvedSkill) continue;
        yield* channels.skills.market
          .installLocal({
            agentId: bot.id,
            skillId: resolvedSkill.id,
            revision: resolvedSkill.version,
          })
          .pipe(Effect.ignore);
      }

      for (const mem of agent.memories) {
        yield* Effect.try({
          try: () => channels.botMemories.createWithInclusion(bot.id, mem.text, mem.inclusion),
          catch: () => null,
        }).pipe(Effect.ignore);
      }
      if (agent.archivedMemories && agent.archivedMemories.length > 0) {
        yield* Effect.try({
          try: () => channels.botMemories.actions.importArchived(bot.id, agent.archivedMemories!),
          catch: () => null,
        }).pipe(Effect.ignore);
      }

      for (const routine of agent.routines) {
        const createdRoutine = yield* Effect.try({
          try: () =>
            channels.agentRoutines.create({
              agentId: bot.id,
              name: routine.name,
              instruction: routine.instruction,
              schedule: routine.schedule,
              timezone: routine.timezone || input.timezone,
              active: routine.active,
              ...(routine.limitPolicy ? { limitPolicy: routine.limitPolicy } : {}),
              ...(routine.missedPolicy ? { missedPolicy: routine.missedPolicy } : {}),
              ...(routine.runIn ? { runIn: routine.runIn } : {}),
              ...(routine.checkScript ? { checkScript: routine.checkScript as never } : {}),
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (createdRoutine) {
          if (routine.key) {
            createdRoutineIdByAgentAndKey.set(`${agent.key}:${routine.key}`, createdRoutine.id);
          }
          const decodedRuns = decodeTransferRuns(routine.runs, false);
          if (decodedRuns.length > 0) {
            yield* Effect.try({
              try: () => channels.agentRoutines.importRuns(bot.id, createdRoutine.id, decodedRuns),
              catch: () => null,
            }).pipe(Effect.ignore);
          }
        }
      }

      for (const whRoutine of agent.webhookRoutines ?? []) {
        const validatedTrigger = validateWebhookRoutineTrigger(whRoutine.trigger);
        if (!validatedTrigger) {
          warnings.push(
            `Skipped webhook routine "${whRoutine.name}" for "${bot.name}" due to invalid trigger configuration.`,
          );
          continue;
        }
        const savedWh = yield* channels.webhooks
          .change({
            target: { botId: bot.id },
            change: {
              _tag: "save",
              name: whRoutine.name,
              instruction: whRoutine.instruction,
              active: whRoutine.active,
              timezone: whRoutine.timezone || input.timezone,
              trigger: {
                kind: "webhook",
                eventType: validatedTrigger.eventType,
                filters: validatedTrigger.filters,
              },
              ...(whRoutine.limitPolicy ? { limitPolicy: whRoutine.limitPolicy } : {}),
              ...(whRoutine.missedPolicy ? { missedPolicy: whRoutine.missedPolicy } : {}),
              ...(whRoutine.runIn ? { runIn: whRoutine.runIn } : {}),
            },
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (savedWh && savedWh._tag === "saved" && whRoutine.key) {
          createdRoutineIdByAgentAndKey.set(`${agent.key}:${whRoutine.key}`, savedWh.routineId);
        }
      }
    }

    // Restore bot DM conversation history after all selected agents have new IDs so cross-bot references remap cleanly.
    if (input.includeHistory) {
      const db = channels.database.connection;
      const v2Sql = Option.isSome(sqlClientOpt) ? sqlClientOpt.value : null;
      const v2SqlThreadCols = v2Sql
        ? yield* sqlClientTableColumns(v2Sql, "orchestration_v2_projection_threads")
        : new Set<string>();
      const v2SqlMsgCols = v2Sql
        ? yield* sqlClientTableColumns(v2Sql, "orchestration_v2_projection_messages")
        : new Set<string>();
      const useV2SqlClient = v2Sql !== null && v2SqlThreadCols.size > 0 && v2SqlMsgCols.size > 0;
      const useV2LocalDb =
        !useV2SqlClient &&
        tableExists(channels, "orchestration_v2_projection_threads") &&
        tableExists(channels, "orchestration_v2_projection_messages");
      const hasLegacyThreads =
        tableExists(channels, "projection_threads") &&
        tableExists(channels, "projection_thread_messages");
      const hasAgentThreads = hasLegacyThreads && tableExists(channels, "projection_agent_threads");
      const insertThread = hasLegacyThreads
        ? db.prepare(
            "INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence) VALUES (?, ?, ?, NULL, ?, ?, 0)",
          )
        : null;
      const insertAgentThread = hasAgentThreads
        ? db.prepare(
            "INSERT INTO projection_agent_threads (thread_id, agent_id, legacy_task_id, origin, title, title_source, outcome, error, created_at, updated_at, archived_at, last_event_sequence) VALUES (?, ?, NULL, ?, ?, ?, 'completed', NULL, ?, ?, ?, 0)",
          )
        : null;
      const insertMessage = hasLegacyThreads
        ? db.prepare(
            "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence, group_start, group_first, group_id, turn_rank) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0)",
          )
        : null;
      const insertV2LocalThread = useV2LocalDb
        ? db.prepare(
            "INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json) VALUES (?, ?, ?, ?, 'full-access', 'default', NULL, ?, ?, ?, NULL, ?)",
          )
        : null;
      const insertV2LocalMessage = useV2LocalDb
        ? db.prepare(
            "INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json) VALUES (?, ?, NULL, NULL, ?, 0, ?, ?, ?)",
          )
        : null;

      for (const agent of manifest.agents) {
        const botId = createdAgentIdByKey.get(agent.key);
        const createdBot = createdBotByKey.get(agent.key);
        if (!botId) continue;
        const candidatePaths = [
          agent.historyFile,
          `agents/${agent.key}/history/index.json`,
          `agents/${agent.key}/history.json`,
        ].filter((p): p is string => typeof p === "string" && isSafeRelPath(p));
        const resolvedHistoryPath = candidatePaths.find((p) => files[p] !== undefined);
        if (!resolvedHistoryPath) continue;
        const parsedHistory = parseHistoryFromArchive(resolvedHistoryPath, files, nowIso);
        const historyAttachmentMap = new Map<string, AttachmentSummary>();
        for (const hFile of parsedHistory.files) {
          const fileBytes = files[hFile.path];
          if (!fileBytes) continue;
          const importedList = yield* channels.mailbox
            .prepareImportedAttachments(
              [],
              [{ name: hFile.name, bytes: Buffer.from(fileBytes), mimeType: hFile.mimeType }],
            )
            .pipe(Effect.orElseSucceed(() => [] as AttachmentSummary[]));
          if (importedList[0]) {
            historyAttachmentMap.set(hFile.id, importedList[0]);
          }
        }
        const defaultProvider =
          agent.modelSelection?.instanceId ??
          (agent.provider === "claude" ? "claudeAgent" : agent.provider || "claudeAgent");
        for (const thread of parsedHistory.threads) {
          const newThreadId = `imported-dm-${yield* random.uuidV4()}`;
          const messageIdMap = new Map<string, string>();
          const preparedMessages: Array<{
            readonly messageId: string;
            readonly author: ConversationMessage["author"];
            readonly text: string;
            readonly status: ConversationMessage["status"];
            readonly itemType: string | null;
            readonly createdAt: string;
            readonly ordinal: number;
            readonly messageJson: string;
            readonly messageObj: ConversationMessage;
          }> = [];

          for (const [index, msg] of thread.messages.entries()) {
            const newMsgId = yield* random.uuidV4();
            messageIdMap.set(msg.id, newMsgId);
            const senderAgentId = msg.senderAgentKey
              ? createdAgentIdByKey.get(msg.senderAgentKey)
              : undefined;
            const replyToMessageId = msg.replyToMessageId
              ? (messageIdMap.get(msg.replyToMessageId) ?? null)
              : undefined;
            const remappedAttachments = msg.attachments
              ? msg.attachments.flatMap((att) => {
                  const mapped = historyAttachmentMap.get(att.id);
                  return mapped ? [mapped] : [];
                })
              : undefined;
            const messageObj: ConversationMessage = {
              id: newMsgId,
              author: msg.author,
              text: msg.text,
              createdAt: msg.createdAt,
              status: normalizeStatus(msg.status),
              ...(msg.itemType !== undefined ? { itemType: msg.itemType } : {}),
              ...(msg.source !== undefined ? { source: msg.source } : {}),
              ...(senderAgentId !== undefined ? { senderAgentId } : {}),
              ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
              ...(msg.reaction !== undefined ? { reaction: msg.reaction } : {}),
              ...(remappedAttachments && remappedAttachments.length > 0
                ? { attachments: remappedAttachments }
                : {}),
            };
            preparedMessages.push({
              messageId: newMsgId,
              author: messageObj.author,
              text: messageObj.text,
              status: messageObj.status,
              itemType: messageObj.itemType ?? null,
              createdAt: messageObj.createdAt,
              ordinal: index + 1,
              messageJson: encodeJsonUnknown(messageObj),
              messageObj,
            });
          }

          if (preparedMessages.length === 0) continue;
          const v2ThreadPayload = encodeJsonUnknown({
            id: newThreadId,
            projectId: createdBot?.projectId ?? botId,
            title: thread.title,
            defaultProvider,
            providerInstanceId: defaultProvider,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: thread.createdAt,
            updatedAt: thread.updatedAt,
            archivedAt: thread.archived ? thread.updatedAt : null,
            deletedAt: null,
            origin: thread.origin,
            titleSource: thread.titleSource,
          });
          let inserted = false;
          if (useV2SqlClient && v2Sql && createdBot?.projectId) {
            inserted = yield* Effect.gen(function* () {
              const archivedAt = thread.archived ? thread.updatedAt : null;
              if (v2SqlThreadCols.has("provider_instance_id")) {
                yield* v2Sql`
                  INSERT INTO orchestration_v2_projection_threads (
                    thread_id, project_id, title, default_provider, provider_instance_id,
                    runtime_mode, interaction_mode, active_provider_thread_id,
                    created_at, updated_at, archived_at, deleted_at, payload_json
                  ) VALUES (
                    ${newThreadId}, ${createdBot.projectId}, ${thread.title}, ${defaultProvider}, ${defaultProvider},
                    'full-access', 'default', NULL,
                    ${thread.createdAt}, ${thread.updatedAt}, ${archivedAt}, NULL, ${v2ThreadPayload}
                  )
                `;
              } else {
                yield* v2Sql`
                  INSERT INTO orchestration_v2_projection_threads (
                    thread_id, project_id, title, default_provider,
                    runtime_mode, interaction_mode, active_provider_thread_id,
                    created_at, updated_at, archived_at, deleted_at, payload_json
                  ) VALUES (
                    ${newThreadId}, ${createdBot.projectId}, ${thread.title}, ${defaultProvider},
                    'full-access', 'default', NULL,
                    ${thread.createdAt}, ${thread.updatedAt}, ${archivedAt}, NULL, ${v2ThreadPayload}
                  )
                `;
              }
              for (const row of preparedMessages) {
                const v2Role = row.author === "agent" ? "assistant" : "user";
                const v2MsgPayload = encodeJsonUnknown({
                  ...row.messageObj,
                  threadId: newThreadId,
                  runId: null,
                  nodeId: null,
                  role: v2Role,
                  streaming: false,
                  updatedAt: row.createdAt,
                });
                if (v2SqlMsgCols.has("search_text") && v2SqlMsgCols.has("cjk_bigrams")) {
                  yield* v2Sql`
                    INSERT INTO orchestration_v2_projection_messages (
                      message_id, thread_id, run_id, node_id, role, streaming,
                      created_at, updated_at, payload_json, search_text, cjk_bigrams
                    ) VALUES (
                      ${row.messageId}, ${newThreadId}, NULL, NULL, ${v2Role}, 0,
                      ${row.createdAt}, ${row.createdAt}, ${v2MsgPayload}, ${row.text}, NULL
                    )
                  `;
                } else {
                  yield* v2Sql`
                    INSERT INTO orchestration_v2_projection_messages (
                      message_id, thread_id, run_id, node_id, role, streaming,
                      created_at, updated_at, payload_json
                    ) VALUES (
                      ${row.messageId}, ${newThreadId}, NULL, NULL, ${v2Role}, 0,
                      ${row.createdAt}, ${row.createdAt}, ${v2MsgPayload}
                    )
                  `;
                }
              }
              return true;
            }).pipe(Effect.orElseSucceed(() => false));
          } else if (
            useV2LocalDb &&
            insertV2LocalThread &&
            insertV2LocalMessage &&
            createdBot?.projectId
          ) {
            inserted = yield* Effect.try({
              try: () => {
                insertV2LocalThread.run(
                  newThreadId,
                  createdBot.projectId,
                  thread.title,
                  defaultProvider,
                  thread.createdAt,
                  thread.updatedAt,
                  thread.archived ? thread.updatedAt : null,
                  v2ThreadPayload,
                );
                for (const row of preparedMessages) {
                  const v2Role = row.author === "agent" ? "assistant" : "user";
                  const v2MsgPayload = encodeJsonUnknown({
                    ...row.messageObj,
                    threadId: newThreadId,
                    runId: null,
                    nodeId: null,
                    role: v2Role,
                    streaming: false,
                    updatedAt: row.createdAt,
                  });
                  insertV2LocalMessage.run(
                    row.messageId,
                    newThreadId,
                    v2Role,
                    row.createdAt,
                    row.createdAt,
                    v2MsgPayload,
                  );
                }
                return true;
              },
              catch: () => false,
            }).pipe(Effect.orElseSucceed(() => false));
          } else if (insertThread && insertMessage) {
            inserted = yield* Effect.try({
              try: () => {
                insertThread.run(
                  newThreadId,
                  botId,
                  thread.title,
                  thread.createdAt,
                  thread.updatedAt,
                );
                if (insertAgentThread) {
                  insertAgentThread.run(
                    newThreadId,
                    botId,
                    thread.origin,
                    thread.title,
                    thread.titleSource,
                    thread.createdAt,
                    thread.updatedAt,
                    thread.archived ? thread.updatedAt : null,
                  );
                }
                for (const row of preparedMessages) {
                  insertMessage.run(
                    newThreadId,
                    row.messageId,
                    row.author,
                    row.status,
                    row.itemType,
                    row.createdAt,
                    row.ordinal,
                    row.messageJson,
                    row.createdAt,
                    row.ordinal,
                    `message:${row.messageId}`,
                  );
                }
                return true;
              },
              catch: () => false,
            }).pipe(Effect.orElseSucceed(() => false));
          }

          if (inserted) {
            importedHistoryThreads += 1;
          } else {
            warnings.push(`Could not restore a history thread for ${agent.name}.`);
          }
        }
      }
    }

    const actor = {
      id: viewer.id || OPENBOT_LOCAL_MEMBER_ID,
      name: viewer.name || "You",
    };
    const hasPinsTable = tableExists(channels, "projection_pinned_thread_messages");
    for (const ch of manifest.channels) {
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
              ...(ch.isolated !== undefined ? { isolated: ch.isolated } : {}),
              ...(ch.icon !== undefined ? { icon: ch.icon as never } : {}),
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
      createdChannelIdByKey.set(ch.key, newChannel.id);
      importedChannels.push({ id: newChannel.id, name: newChannel.name });

      if (ch.folders?.length) {
        warnings.push(
          `Skipped ${ch.folders.length} local folder(s) for channel "#${newChannel.name}"; re-attach local folders manually on this host.`,
        );
      }
      if (ch.image && isSafeRelPath(ch.image) && files[ch.image]) {
        const imgBytes = files[ch.image]!;
        const ext = path.extname(ch.image).toLowerCase();
        const mimeType =
          ext === ".jpg" || ext === ".jpeg"
            ? ("image/jpeg" as const)
            : ext === ".webp"
              ? ("image/webp" as const)
              : ("image/png" as const);
        const savedImg = yield* savePicture(newChannel.id, {
          bytes: imgBytes,
          mimeType,
        }).pipe(Effect.orElseSucceed(() => null));
        if (savedImg) {
          yield* Effect.try({
            try: () => {
              const currentCh = channels.service.store.get(newChannel.id);
              channels.service.store.update({
                ...currentCh,
                imageUrl: savedImg.url,
              });
            },
            catch: () => null,
          }).pipe(Effect.ignore);
        }
      }

      const channelAttachmentMap = new Map<string, AttachmentSummary>();
      for (const chFile of ch.files ?? []) {
        if (!isSafeRelPath(chFile.archivePath) || !files[chFile.archivePath]) continue;
        const fileBytes = files[chFile.archivePath]!;
        const importedFiles = yield* channels.mailbox
          .prepareImportedAttachments(
            [],
            [{ name: chFile.name, bytes: Buffer.from(fileBytes), mimeType: chFile.mimeType }],
          )
          .pipe(Effect.orElseSucceed(() => [] as AttachmentSummary[]));
        if (importedFiles[0]) {
          channelAttachmentMap.set(chFile.id, importedFiles[0]);
        }
      }

      for (const memText of ch.memories) {
        yield* Effect.try({
          try: () => channels.service.createMemory({ channelId: newChannel.id, text: memText }),
          catch: () => null,
        }).pipe(Effect.ignore);
      }
      for (const routine of ch.routines) {
        const createdChRoutine = yield* Effect.try({
          try: () =>
            channels.routines.create({
              channelId: newChannel.id,
              name: routine.name,
              instruction: routine.instruction,
              schedule: routine.schedule,
              timezone: routine.timezone || input.timezone,
              active: routine.active,
              ...(routine.limitPolicy ? { limitPolicy: routine.limitPolicy } : {}),
              ...(routine.missedPolicy ? { missedPolicy: routine.missedPolicy } : {}),
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (createdChRoutine) {
          const decodedRuns = decodeTransferRuns(routine.runs, true);
          if (decodedRuns.length > 0) {
            yield* Effect.try({
              try: () =>
                channels.routines.importRuns(newChannel.id, createdChRoutine.id, decodedRuns),
              catch: () => null,
            }).pipe(Effect.ignore);
          }
        }
      }
      for (const whRoutine of ch.webhookRoutines ?? []) {
        const validatedTrigger = validateWebhookRoutineTrigger(whRoutine.trigger);
        if (!validatedTrigger) {
          warnings.push(
            `Skipped webhook routine "${whRoutine.name}" for channel "#${newChannel.name}" due to invalid trigger configuration.`,
          );
          continue;
        }
        yield* channels.webhooks
          .change({
            target: { channelId: newChannel.id },
            change: {
              _tag: "save",
              name: whRoutine.name,
              instruction: whRoutine.instruction,
              active: whRoutine.active,
              timezone: whRoutine.timezone || input.timezone,
              trigger: {
                kind: "webhook",
                eventType: validatedTrigger.eventType,
                filters: validatedTrigger.filters,
              },
            },
          })
          .pipe(Effect.ignore);
      }

      if (input.includeChannelMessages) {
        const messagePaths =
          ch.messagesFiles && ch.messagesFiles.length > 0
            ? ch.messagesFiles
            : [ch.messagesFile ?? `channels/${ch.key}/messages.json`];
        const serializedMessages: SerializedChannelMessage[] = [];
        for (const messagesPath of messagePaths) {
          if (!isSafeRelPath(messagesPath)) continue;
          serializedMessages.push(...parseChannelMessagesFile(files[messagesPath], nowIso));
        }
        if (serializedMessages.length > 0) {
          const idMap = new Map<string, string>();
          const restoredMessages: ChannelMessage[] = [];
          const pinsToRestore: Array<{
            readonly messageId: string;
            readonly pin: SerializedPin;
          }> = [];

          for (const entry of serializedMessages) {
            let author = entry.author;
            if (author.kind === "agent") {
              const newAgentId = createdAgentIdByKey.get(author.id);
              if (!newAgentId) continue;
              author = { ...author, id: newAgentId };
            } else if (
              author.kind === "member" &&
              manifest.exporter &&
              author.id === manifest.exporter
            ) {
              author = { kind: "member", id: actor.id, name: actor.name };
            }

            const newMessageId = yield* random.uuidV4();
            idMap.set(entry.id, newMessageId);

            const senderAgentId = entry.message.senderAgentKey
              ? createdAgentIdByKey.get(entry.message.senderAgentKey)
              : undefined;
            const replyToMessageId = entry.message.replyToMessageId
              ? (idMap.get(entry.message.replyToMessageId) ?? undefined)
              : undefined;
            const reactions = restoreReactions(entry.message.reactions, createdAgentIdByKey);
            const reaction =
              typeof entry.message.reaction === "string" &&
              isMessageReaction(entry.message.reaction)
                ? entry.message.reaction
                : undefined;
            const remappedAttachments = entry.message.attachments
              ? entry.message.attachments.flatMap((att) => {
                  const mapped = channelAttachmentMap.get(att.id);
                  return mapped ? [mapped] : [];
                })
              : undefined;

            restoredMessages.push({
              id: newMessageId,
              channelId: newChannel.id,
              sequence: 0,
              author,
              taskId: null,
              superseded: entry.superseded,
              message: {
                id: newMessageId,
                author: entry.message.author,
                text: entry.message.text,
                createdAt: entry.message.createdAt,
                status: normalizeStatus(entry.message.status),
                ...(entry.message.itemType !== undefined
                  ? { itemType: entry.message.itemType }
                  : {}),
                ...(entry.message.source !== undefined ? { source: entry.message.source } : {}),
                ...(senderAgentId !== undefined ? { senderAgentId } : {}),
                ...(entry.message.senderMember !== undefined
                  ? { senderMember: entry.message.senderMember }
                  : {}),
                ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
                ...(reaction !== undefined ? { reaction } : {}),
                ...(reactions !== undefined ? { reactions } : {}),
                ...(remappedAttachments && remappedAttachments.length > 0
                  ? { attachments: remappedAttachments }
                  : {}),
              },
            });

            if (entry.pinned) {
              pinsToRestore.push({ messageId: newMessageId, pin: entry.pinned });
            }
          }

          if (restoredMessages.length > 0) {
            const restoredOk = yield* Effect.try({
              try: () => {
                channels.service.store.update(channels.service.store.get(newChannel.id), {
                  messages: restoredMessages,
                });
                return true;
              },
              catch: () => false,
            }).pipe(Effect.orElseSucceed(() => false));

            if (restoredOk) {
              importedChannelMessages += restoredMessages.length;
              if (hasPinsTable && pinsToRestore.length > 0 && members[0]) {
                const contextThreadId = yield* Effect.try({
                  try: () =>
                    channels.service.store.context(newChannel.id, members[0]!.agentId).threadId,
                  catch: () => null,
                }).pipe(Effect.orElseSucceed(() => null));
                if (contextThreadId) {
                  const insertPin = channels.database.connection.prepare(
                    "INSERT OR IGNORE INTO projection_pinned_thread_messages (thread_id, message_id, pinned_at, pinned_by_kind, pinned_by_id, pinned_by_name) VALUES (?, ?, ?, ?, ?, ?)",
                  );
                  for (const { messageId, pin } of pinsToRestore) {
                    const pinnedById =
                      pin.pinnedByKind === "agent" && pin.pinnedById
                        ? (createdAgentIdByKey.get(pin.pinnedById) ?? null)
                        : pin.pinnedById;
                    if (pin.pinnedByKind === "agent" && !pinnedById) continue;
                    const pinnedByName =
                      pin.pinnedByKind === "agent"
                        ? null
                        : pinnedById
                          ? (pin.pinnedByName ?? actor.name)
                          : null;
                    yield* Effect.try({
                      try: () =>
                        insertPin.run(
                          contextThreadId,
                          messageId,
                          pin.pinnedAt,
                          pin.pinnedByKind,
                          pinnedById,
                          pinnedByName,
                        ),
                      catch: () => null,
                    }).pipe(Effect.ignore);
                  }
                }
              }
            } else {
              warnings.push(`Could not restore messages for channel #${ch.name}.`);
            }
          }
        }
      }

      if (ch.archived === true) {
        yield* Effect.try({
          try: () => {
            const currentCh = channels.service.store.get(newChannel.id);
            channels.service.store.update({ ...currentCh, archived: true });
          },
          catch: () => null,
        }).pipe(Effect.ignore);
      }
    }

    if (input.includeWorkflows) {
      for (const wf of manifest.workflows.slice(0, 200)) {
        const placeholderConverted =
          wf.graph && typeof wf.graph === "object" && !Array.isArray(wf.graph)
            ? (() => {
                const rawObj = wf.graph as Record<string, unknown>;
                if (!Array.isArray(rawObj.nodes) || !Array.isArray(rawObj.edges)) return wf.graph;
                const ph = workflowGraphPlaceholders(rawObj as never);
                return { ...rawObj, nodes: ph.nodes, edges: ph.edges };
              })()
            : wf.graph;
        const remapped = remapTransferWorkflowGraph(
          placeholderConverted,
          { agent: createdAgentIdByKey, channel: createdChannelIdByKey },
          false,
        );
        const validated = yield* Effect.try({
          try: () =>
            WorkflowInputs.parseCreateWorkflow({
              title: wf.title.slice(0, 160),
              graph: remapped.graph,
              paused: true,
            }),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (!validated) {
          warnings.push(`Skipped invalid workflow "${wf.title}" during import.`);
          continue;
        }
        const createdWf = yield* channels.workflows.runtime
          .create(validated)
          .pipe(Effect.orElseSucceed(() => null));
        if (createdWf) {
          importedWorkflows += 1;
          if (wf.format !== undefined && workflowFormatIsNewer(wf.format)) {
            warnings.push(
              `Workflow "${wf.title}" uses settings from a newer OpenBot version; review its steps.`,
            );
          }
          if (wf.relink) {
            warnings.push(
              `Imported workflow "${wf.title}" paused; reconnect its external triggers/outputs on this host.`,
            );
          }
        }
      }
    }

    let restoredSidebar = false;
    if (input.includeSettings && manifest.settings) {
      if (manifest.settings.sidebarFolders.length > 0) {
        yield* restoreSidebarFolders(
          manifest.settings.sidebarFolders,
          createdAgentIdByKey,
          createdChannelIdByKey,
        );
        restoredSidebar = true;
      }

      if (
        manifest.settings.mcpServers &&
        manifest.settings.mcpServers.length > 0 &&
        Option.isSome(serverSettingsOption)
      ) {
        const currentSettings = yield* serverSettingsOption.value.getSettings.pipe(
          Effect.orElseSucceed(() => null),
        );
        if (currentSettings) {
          const nextServers: Record<string, McpServerConfig> = {
            ...currentSettings.mcpServers,
          };
          const existingMcpNames = new Set(Object.keys(nextServers));
          let addedCount = 0;
          for (const rawServer of manifest.settings.mcpServers) {
            const sanitized = sanitizeImportedMcpServer(rawServer);
            if (!sanitized) {
              warnings.push("Skipped an invalid MCP server configuration in transfer archive.");
              continue;
            }
            const safeName = suggestMcpServerName(sanitized.name, new Set());
            if (existingMcpNames.has(safeName)) continue;
            nextServers[safeName] = sanitized.config;
            existingMcpNames.add(safeName);
            addedCount += 1;
          }
          if (addedCount > 0) {
            yield* serverSettingsOption.value
              .updateSettings({ mcpServers: nextServers })
              .pipe(Effect.ignore);
            warnings.push(
              `Imported ${addedCount} MCP server(s) disabled with empty secret placeholders; review and enable them in Settings.`,
            );
          }
        }
      }

      for (const flow of manifest.settings.routineFlows ?? []) {
        const fromAgentId = createdAgentIdByKey.get(flow.fromAgentKey);
        const toAgentId = createdAgentIdByKey.get(flow.toAgentKey);
        const routineId = createdRoutineIdByAgentAndKey.get(
          `${flow.fromAgentKey}:${flow.routineKey}`,
        );
        if (!fromAgentId || !toAgentId || !routineId) continue;
        yield* channels.flows.runtime
          .connect({
            routineId,
            fromAgentId,
            toAgentId,
            instruction: flow.instruction,
          })
          .pipe(Effect.ignore);
      }

      for (const pos of manifest.settings.routineFlowPositions ?? []) {
        const agentId = createdAgentIdByKey.get(pos.agentKey);
        if (!agentId) continue;
        let mappedNodeKey: string | null = null;
        if (pos.nodeKey.startsWith("agent:")) {
          const targetId = createdAgentIdByKey.get(pos.nodeKey.slice("agent:".length));
          if (targetId) mappedNodeKey = `agent:${targetId}`;
        } else if (pos.nodeKey.startsWith("routine:")) {
          const routineKey = pos.nodeKey.slice("routine:".length);
          const routineId = createdRoutineIdByAgentAndKey.get(`${pos.agentKey}:${routineKey}`);
          if (routineId) mappedNodeKey = `routine:${routineId}`;
        }
        if (!mappedNodeKey) continue;
        yield* channels.flows.runtime
          .savePosition({ agentId, nodeKey: mappedNodeKey, x: pos.x, y: pos.y })
          .pipe(Effect.ignore);
      }
    }

    if (input.includeServerPreferences) {
      const prefsPath = manifest.serverPreferencesFile ?? SERVER_PREFERENCES_NAME;
      const serverPrefs =
        manifest.serverPreferences ??
        (isSafeRelPath(prefsPath) ? parseServerPreferencesFile(files[prefsPath]) : null);
      if (serverPrefs) {
        let anyApplied = false;
        let skippedPrefs = 0;
        const extras = serverPrefs.extraPreferences ?? {};
        const nextStoredPrefs = yield* readPersistedServerPrefs();
        let storedPrefsDirty = false;
        const settingsPatch: Record<string, unknown> = {};

        if (serverPrefs.openbotSkillLearning !== undefined) {
          settingsPatch.openbotSkillLearning = serverPrefs.openbotSkillLearning;
        }
        if (serverPrefs.openbotMemoryReviewInterval !== undefined) {
          settingsPatch.openbotMemoryReviewInterval = serverPrefs.openbotMemoryReviewInterval;
        }
        if ("cacheExpiryCompaction" in extras) {
          if (typeof extras.cacheExpiryCompaction === "boolean") {
            settingsPatch.idleCompaction = extras.cacheExpiryCompaction
              ? "beforeCacheExpires"
              : "off";
            nextStoredPrefs.cacheExpiryCompaction = extras.cacheExpiryCompaction;
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("backgroundCompaction" in extras) {
          if (typeof extras.backgroundCompaction === "boolean") {
            settingsPatch.backgroundCompactionEnabled = extras.backgroundCompaction;
            yield* channels.agentExtras.backgroundCompactionControl
              .set(extras.backgroundCompaction)
              .pipe(Effect.ignore);
            anyApplied = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("promptSuggestions" in extras) {
          if (typeof extras.promptSuggestions === "boolean") {
            settingsPatch.promptSuggestionsEnabled = extras.promptSuggestions;
            yield* channels.agentExtras.promptSuggestionsControl
              .set(extras.promptSuggestions)
              .pipe(Effect.ignore);
            anyApplied = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("modelVisibility" in extras) {
          const rawVis = extras.modelVisibility;
          if (
            Array.isArray(rawVis) &&
            rawVis.length <= MAX_MODEL_VISIBILITY_PROVIDERS &&
            rawVis.every(
              (entry) =>
                isRecord(entry) &&
                typeof entry.provider === "string" &&
                entry.provider.length > 0 &&
                entry.provider.length <= 128 &&
                Array.isArray(entry.hidden) &&
                entry.hidden.length <= MAX_MODEL_VISIBILITY_MODELS &&
                entry.hidden.every((m) => typeof m === "string" && m.length <= 256),
            )
          ) {
            const parsedVis = rawVis as Array<{
              readonly provider: string;
              readonly hidden: string[];
            }>;
            nextStoredPrefs.modelVisibility = parsedVis;
            storedPrefsDirty = true;
            if (Option.isSome(serverSettingsOption)) {
              const current = yield* serverSettingsOption.value.getSettings.pipe(
                Effect.orElseSucceed(() => null),
              );
              const existingPrefs = current?.providerModelPreferences ?? {};
              const mergedPrefs: Record<
                string,
                { readonly hiddenModels: string[]; readonly modelOrder: string[] }
              > = {};
              for (const [key, val] of Object.entries(existingPrefs)) {
                mergedPrefs[key] = {
                  hiddenModels: [...val.hiddenModels],
                  modelOrder: [...val.modelOrder],
                };
              }
              for (const entry of parsedVis) {
                const instanceId = ProviderInstanceId.make(entry.provider);
                mergedPrefs[instanceId] = {
                  hiddenModels: [...entry.hidden],
                  modelOrder: mergedPrefs[instanceId]?.modelOrder ?? [],
                };
              }
              settingsPatch.providerModelPreferences = mergedPrefs;
            }
          } else {
            skippedPrefs += 1;
          }
        }
        if ("claudeCompactWindow" in extras && extras.claudeCompactWindow !== null) {
          if (
            typeof extras.claudeCompactWindow === "number" &&
            Number.isInteger(extras.claudeCompactWindow) &&
            extras.claudeCompactWindow > 0
          ) {
            nextStoredPrefs.claudeCompactWindow = extras.claudeCompactWindow;
            storedPrefsDirty = true;
            if (Option.isSome(serverSettingsOption)) {
              const current = yield* serverSettingsOption.value.getSettings.pipe(
                Effect.orElseSucceed(() => null),
              );
              const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
              const claudeEntry = current?.providerInstances?.[claudeInstanceId];
              if (claudeEntry && isRecord(claudeEntry.config)) {
                settingsPatch.providerInstances = {
                  ...current.providerInstances,
                  [claudeInstanceId]: {
                    ...claudeEntry,
                    config: {
                      ...claudeEntry.config,
                      autoCompactWindow: String(extras.claudeCompactWindow),
                    },
                  },
                };
              }
            }
          } else {
            skippedPrefs += 1;
          }
        }

        if (Option.isSome(serverSettingsOption) && Object.keys(settingsPatch).length > 0) {
          const updated = yield* serverSettingsOption.value
            .updateSettings(settingsPatch as never)
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (updated) {
            anyApplied = true;
          } else {
            warnings.push("Could not restore OpenBot server preferences.");
          }
        }

        const policyPatch: Record<string, unknown> = {};
        if (serverPrefs.timezone !== undefined) policyPatch.timezone = serverPrefs.timezone;
        if (serverPrefs.personality !== undefined) {
          policyPatch.sharedPersonality =
            typeof serverPrefs.personality === "string"
              ? serverPrefs.personality
              : serverPrefs.personality.text;
        }
        if (serverPrefs.sharedInstructions !== undefined) {
          policyPatch.sharedInstructions =
            typeof serverPrefs.sharedInstructions === "string"
              ? serverPrefs.sharedInstructions
              : serverPrefs.sharedInstructions.text;
        }
        if (serverPrefs.memoryLimit !== undefined) {
          policyPatch.agentMemoryLimit =
            typeof serverPrefs.memoryLimit === "number"
              ? serverPrefs.memoryLimit
              : serverPrefs.memoryLimit.limit;
        }
        if (serverPrefs.browsingMemory !== undefined) {
          policyPatch.browsingMemoryEnabled = serverPrefs.browsingMemory.enabled;
        }
        if (serverPrefs.turnLimits !== undefined) {
          if (serverPrefs.turnLimits.maxTurnsPerRun !== undefined) {
            policyPatch.maxTurnsPerRun = serverPrefs.turnLimits.maxTurnsPerRun;
          }
          if (serverPrefs.turnLimits.maxAgents !== undefined) {
            policyPatch.maxAgents = serverPrefs.turnLimits.maxAgents;
          }
          if (serverPrefs.turnLimits.agentTaskLimit !== undefined) {
            policyPatch.agentTaskLimit = serverPrefs.turnLimits.agentTaskLimit;
          }
        }
        if (viewer.admin && "ownerNotificationLevel" in extras) {
          const level = extras.ownerNotificationLevel;
          if (level === "all" || level === "mentions" || level === "muted" || level === "none") {
            const currentPolicy = channels.adminPolicies.policies();
            policyPatch.notificationDefaults = {
              ...currentPolicy.notificationDefaults,
              mode: level === "none" ? "muted" : level,
            };
          } else if (level !== null) {
            skippedPrefs += 1;
          }
        }
        if (Object.keys(policyPatch).length > 0) {
          const updatedPolicy = yield* channels.adminPolicies
            .updatePolicies(policyPatch as never)
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (updatedPolicy) {
            anyApplied = true;
          }
        }

        if (serverPrefs.busyMessageMode !== undefined) {
          const mode =
            typeof serverPrefs.busyMessageMode === "string"
              ? serverPrefs.busyMessageMode
              : serverPrefs.busyMessageMode.mode;
          nextStoredPrefs.busyMessageMode = { mode };
          storedPrefsDirty = true;
        }
        if ("agentDefaults" in extras) {
          if (isRecord(extras.agentDefaults)) {
            nextStoredPrefs.agentDefaults = extras.agentDefaults;
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("promptCacheTtl" in extras) {
          if (extras.promptCacheTtl === "5m" || extras.promptCacheTtl === "1h") {
            nextStoredPrefs.promptCacheTtl = extras.promptCacheTtl;
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("claudeUserSetup" in extras) {
          if (typeof extras.claudeUserSetup === "boolean") {
            nextStoredPrefs.claudeUserSetup = extras.claudeUserSetup;
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("mediaApprovalCredits" in extras) {
          if (
            typeof extras.mediaApprovalCredits === "number" ||
            isRecord(extras.mediaApprovalCredits)
          ) {
            nextStoredPrefs.mediaApprovalCredits = extras.mediaApprovalCredits;
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("contextCompactionSizes" in extras) {
          if (Array.isArray(extras.contextCompactionSizes)) {
            nextStoredPrefs.contextCompactionSizes = extras.contextCompactionSizes;
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("machineAlerts" in extras) {
          if (isRecord(extras.machineAlerts)) {
            // Never transfer responsibleMemberId across hosts (member ids are instance-local).
            nextStoredPrefs.machineAlerts = {
              ...extras.machineAlerts,
              responsibleMemberId: null,
            };
            storedPrefsDirty = true;
          } else {
            skippedPrefs += 1;
          }
        }
        if ("googleAppsUsage" in extras) {
          if (isRecord(extras.googleAppsUsage)) {
            nextStoredPrefs.googleAppsUsage = extras.googleAppsUsage;
            storedPrefsDirty = true;
            const limitCredits = extras.googleAppsUsage.limitCredits;
            if (
              limitCredits === null ||
              (typeof limitCredits === "number" &&
                Number.isFinite(limitCredits) &&
                limitCredits >= 0)
            ) {
              yield* channels.googleApps
                .action({
                  _tag: "setLimit",
                  limitCredits: limitCredits === null ? null : Math.floor(limitCredits),
                })
                .pipe(Effect.ignore);
              anyApplied = true;
            }
          } else {
            skippedPrefs += 1;
          }
        }
        if (storedPrefsDirty) {
          yield* writePersistedServerPrefs(nextStoredPrefs);
          anyApplied = true;
        }
        if (skippedPrefs > 0) {
          warnings.push(`Skipped ${skippedPrefs} invalid server preference(s).`);
        }

        if (
          !restoredSidebar &&
          serverPrefs.sidebarFolders &&
          serverPrefs.sidebarFolders.length > 0
        ) {
          yield* restoreSidebarFolders(
            serverPrefs.sidebarFolders,
            createdAgentIdByKey,
            createdChannelIdByKey,
          );
          anyApplied = true;
        }
        if (serverPrefs.sidebarOrder && serverPrefs.sidebarOrder.length > 0) {
          yield* restoreSidebarOrder(
            serverPrefs.sidebarOrder,
            createdAgentIdByKey,
            createdChannelIdByKey,
          );
          anyApplied = true;
        }
        appliedServerPreferences = anyApplied;
      }
    }

    yield* PubSub.publish(channels.events, { type: "bots" });
    return {
      _tag: "applied" as const,
      importedAgents,
      importedChannels,
      importedWorkflows,
      importedChannelMessages,
      importedHistoryThreads,
      appliedServerPreferences,
      skipped,
      warnings,
    };
  });

  const importZipBuffer = Effect.fn("OpenBot.transferImportZipBuffer")(function* (
    bytes: Uint8Array,
    options?: BotTransferImportOptions,
  ): Effect.fn.Return<AppliedResult, OpenBotBotError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const { manifest, files } = yield* parseArchive(bytes);
        const viewer: BotTransferViewer = options?.viewer ?? {
          id: OPENBOT_LOCAL_MEMBER_ID,
          name: "You",
          admin: true,
        };
        return yield* applyArchive(
          manifest,
          files,
          {
            agentKeys: options?.agentKeys ?? manifest.agents.map((a) => a.key),
            channelKeys: options?.channelKeys ?? manifest.channels.map((c) => c.key),
            includeChannelMessages: options?.includeChannelMessages !== false,
            includeHistory: options?.includeHistory !== false,
            includeWorkflows: options?.includeWorkflows !== false,
            includeSettings: options?.includeSettings !== false,
            includeServerPreferences: options?.includeServerPreferences !== false,
            timezone: options?.timezone || channels.adminPolicies.effectiveTimezone(),
          },
          viewer,
        );
      }),
    );
  });

  const handle = Effect.fn("OpenBot.transfer")(function* (
    input: OpenBotTransferAction,
    owner: string,
    viewer: BotTransferViewer,
  ): Effect.fn.Return<OpenBotTransferResult, OpenBotBotError> {
    if (input._tag === "copyToRemote") {
      const targetUrl = validateRemoteTargetUrl(input.targetUrl);
      if (!targetUrl) {
        return yield* failed(
          "Target server URL must use https:// (or http://localhost / http://127.0.0.1).",
        );
      }
      const built = yield* lock.withPermit(buildExportArchive(input, viewer));

      const basePath = targetUrl.pathname.replace(/\/+$/u, "");
      const destination = new URL(`${targetUrl.origin}${basePath}/api/openbot/transfer/import`);
      destination.searchParams.set(
        "includeChannelMessages",
        String(input.includeChannels && input.includeChannelMessages !== false),
      );
      destination.searchParams.set("includeHistory", String(input.includeHistory === true));
      destination.searchParams.set("includeWorkflows", String(input.includeWorkflows));
      destination.searchParams.set("includeSettings", String(input.includeSettings));
      destination.searchParams.set(
        "includeServerPreferences",
        String(input.includeServerPreferences === true),
      );
      destination.searchParams.set("timezone", input.timezone);

      const headers: Record<string, string> = {
        "content-type": "application/zip",
        accept: "application/json",
      };
      const authToken = input.authToken?.trim();
      if (authToken) {
        headers.authorization = `Bearer ${authToken}`;
      }

      const response = yield* HttpClient.post(destination.href, {
        headers,
        body: HttpBody.uint8Array(built.bytes, "application/zip"),
      }).pipe(
        Effect.timeout(REMOTE_COPY_TIMEOUT_MS),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provide(FetchHttpClient.layer),
        Effect.mapError((error) =>
          failed(
            `Could not reach target server: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ),
      );

      if (response.status < 200 || response.status >= 300) {
        const bodyText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        const detail = bodyText.trim().slice(0, 240);
        return yield* failed(
          detail
            ? `Target server rejected transfer (${response.status}): ${detail}`
            : `Target server rejected transfer (${response.status}).`,
        );
      }

      const remoteJson = yield* response.json.pipe(
        Effect.mapError(() => failed("Target server returned an invalid transfer response.")),
      );
      const decoded = decodeRemoteApplied(remoteJson);
      if (!decoded) {
        return yield* failed("Target server returned an unrecognized transfer response.");
      }

      const mergedWarnings = [...new Set([...built.warnings, ...decoded.warnings])];
      return {
        _tag: "copiedToRemote" as const,
        targetUrl: targetUrl.origin,
        importedAgents: decoded.importedAgents,
        importedChannels: decoded.importedChannels,
        importedWorkflows: decoded.importedWorkflows,
        ...(decoded.importedChannelMessages !== undefined
          ? { importedChannelMessages: decoded.importedChannelMessages }
          : {}),
        ...(decoded.importedHistoryThreads !== undefined
          ? { importedHistoryThreads: decoded.importedHistoryThreads }
          : {}),
        ...(decoded.appliedServerPreferences !== undefined
          ? { appliedServerPreferences: decoded.appliedServerPreferences }
          : {}),
        warnings: mergedWarnings,
      };
    }

    return yield* lock.withPermit(
      Effect.gen(function* () {
        yield* pruneExpiredStaging();
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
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
            yield* ensureStagingDir();
            const built = yield* buildExportArchive(input, viewer);
            const token = yield* random.uuidV4();
            const filePath = path.join(stagingDir, `export-${token}.zip`);
            const sha256 = yield* sha256Hex(built.bytes);
            yield* fs
              .writeFile(filePath, built.bytes, { mode: 0o600 })
              .pipe(Effect.mapError(() => failed("Could not stage exported transfer archive.")));
            exportsByToken.set(token, {
              owner,
              filePath,
              size: built.bytes.byteLength,
              sha256,
              expiresAt: nowMs + TRANSFER_STAGING_TTL_MS,
            });
            return {
              _tag: "exported" as const,
              token,
              fileName: built.fileName,
              size: built.bytes.byteLength,
              warnings: built.warnings,
            };
          }

          case "downloadPart": {
            const pending = exportsByToken.get(input.token);
            if (!pending || pending.owner !== owner) {
              return yield* failed("Export archive not found for this session.");
            }
            const length = Math.min(input.length, OPENBOT_TRANSFER_PART_BYTES);
            const start = Math.min(input.offset, pending.size);
            const end = Math.min(start + length, pending.size);
            const slice = yield* readFileSlice(pending.filePath, start, end - start);
            const done = end >= pending.size;
            if (done) {
              exportsByToken.delete(input.token);
              yield* removeStagingFile(pending.filePath);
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
            yield* ensureStagingDir();
            const uploadId = yield* random.uuidV4();
            const filePath = path.join(stagingDir, `upload-${uploadId}.part`);
            yield* fs
              .writeFile(filePath, new Uint8Array(0), { mode: 0o600 })
              .pipe(Effect.mapError(() => failed("Could not initialize upload staging file.")));
            uploadsById.set(uploadId, {
              owner,
              size: input.size,
              filePath,
              received: 0,
              expiresAt: nowMs + TRANSFER_STAGING_TTL_MS,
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
            yield* fs
              .writeFile(upload.filePath, input.bytes, { flag: "a", mode: 0o600 })
              .pipe(
                Effect.mapError(() => failed("Could not append upload chunk to staging file.")),
              );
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
            const full = yield* fs
              .readFile(upload.filePath)
              .pipe(Effect.mapError(() => failed("Could not read staged upload archive.")));
            if (full.byteLength !== upload.size) {
              yield* removeStagingFile(upload.filePath);
              return yield* failed("Staged upload size mismatch.");
            }
            const sha256 = yield* sha256Hex(full);
            const parsedArchive = yield* parseArchive(full).pipe(
              Effect.tapError(() => removeStagingFile(upload.filePath)),
            );
            const { manifest, files: unzipped } = parsedArchive;

            const existingNames = new Set(
              channels.bots.all().map((b) => b.name.trim().toLowerCase()),
            );

            const nowIso = DateTime.formatIso(yield* DateTime.now);
            let historyThreadCount = 0;
            const previewAgents: OpenBotTransferPreviewAgent[] = manifest.agents.map((a) => {
              const candidatePaths = [
                a.historyFile,
                `agents/${a.key}/history/index.json`,
                `agents/${a.key}/history.json`,
              ].filter((p): p is string => typeof p === "string" && isSafeRelPath(p));
              const resolvedHistoryPath = candidatePaths.find((p) => unzipped[p] !== undefined);
              const count =
                typeof a.historyThreadCount === "number"
                  ? a.historyThreadCount
                  : resolvedHistoryPath
                    ? parseHistoryFromArchive(resolvedHistoryPath, unzipped, nowIso).threads.length
                    : 0;
              historyThreadCount += count;
              return {
                key: a.key,
                name: a.name,
                title: a.title,
                memoryCount: a.memories.length,
                routineCount: a.routines.length,
                fileCount: a.fileCount,
                fileBytes: a.fileBytes,
                nameExists: existingNames.has(a.name.trim().toLowerCase()),
              };
            });

            let channelMessageCount = 0;
            const previewChannels: OpenBotTransferPreviewChannel[] = manifest.channels.map((c) => {
              const messagePaths =
                c.messagesFiles && c.messagesFiles.length > 0
                  ? c.messagesFiles
                  : [c.messagesFile ?? `channels/${c.key}/messages.json`];
              let count = typeof c.messageCount === "number" ? c.messageCount : 0;
              if (count === 0) {
                for (const mp of messagePaths) {
                  if (!isSafeRelPath(mp)) continue;
                  count += parseChannelMessagesFile(unzipped[mp], nowIso).length;
                }
              }
              channelMessageCount += count;
              return {
                key: c.key,
                name: c.name,
                title: c.title,
                memberKeys: [...c.memberKeys],
                leadKey: c.leadKey,
                memoryCount: c.memories.length,
                routineCount: c.routines.length,
                messageCount: count,
              };
            });

            const prefsPath = manifest.serverPreferencesFile ?? SERVER_PREFERENCES_NAME;
            const hasServerPreferences =
              manifest.serverPreferences != null ||
              (isSafeRelPath(prefsPath) &&
                parseServerPreferencesFile(unzipped[prefsPath]) !== null);

            const token = yield* random.uuidV4();
            const previewFilePath = path.join(stagingDir, `preview-${token}.zip`);
            yield* fs.rename(upload.filePath, previewFilePath).pipe(
              Effect.tapError(() => removeStagingFile(upload.filePath)),
              Effect.mapError(() => failed("Could not stage preview archive on disk.")),
            );
            previewsByToken.set(token, {
              owner,
              manifest,
              filePath: previewFilePath,
              sha256,
              expiresAt: nowMs + TRANSFER_STAGING_TTL_MS,
            });
            return {
              _tag: "preview" as const,
              token,
              appVersion: manifest.appVersion,
              exportedAt: manifest.exportedAt || null,
              agents: previewAgents,
              channels: previewChannels,
              workflowCount: manifest.workflows.length,
              hasSettings: manifest.settings !== null,
              channelMessageCount,
              historyThreadCount,
              hasServerPreferences,
              warnings: [],
            };
          }

          case "discard": {
            const preview = previewsByToken.get(input.token);
            if (preview && preview.owner === owner) {
              previewsByToken.delete(input.token);
              yield* removeStagingFile(preview.filePath);
            }
            const exp = exportsByToken.get(input.token);
            if (exp && exp.owner === owner) {
              exportsByToken.delete(input.token);
              yield* removeStagingFile(exp.filePath);
            }
            return { _tag: "discarded" as const };
          }

          case "apply": {
            const pending = previewsByToken.get(input.token);
            if (!pending || pending.owner !== owner) {
              return yield* failed("Transfer preview not found or already used.");
            }
            previewsByToken.delete(input.token);
            return yield* Effect.gen(function* () {
              const stagedBytes = yield* fs
                .readFile(pending.filePath)
                .pipe(Effect.mapError(() => failed("Could not read staged transfer archive.")));
              const actualSha256 = yield* sha256Hex(stagedBytes);
              if (actualSha256 !== pending.sha256) {
                return yield* failed(
                  "Staged transfer archive failed SHA-256 integrity verification.",
                );
              }
              const { manifest, files } = yield* parseArchive(stagedBytes);
              return yield* applyArchive(
                manifest,
                files,
                {
                  agentKeys: input.agentKeys,
                  channelKeys: input.channelKeys,
                  includeChannelMessages: input.includeChannelMessages !== false,
                  includeHistory: input.includeHistory !== false,
                  includeWorkflows: input.includeWorkflows,
                  includeSettings: input.includeSettings,
                  includeServerPreferences: input.includeServerPreferences === true,
                  timezone: input.timezone.trim() || channels.adminPolicies.effectiveTimezone(),
                },
                viewer,
              );
            }).pipe(Effect.ensuring(removeStagingFile(pending.filePath)));
          }
        }
      }),
    );
  });

  return Object.assign(handle, { importZipBuffer });
});

const sectionNameByKey = (map: Map<string, string>, name: string, id: string): void => {
  const key = name.trim().toLowerCase();
  if (key) map.set(key, id);
};
