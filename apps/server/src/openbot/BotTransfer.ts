import {
  OPENBOT_LOCAL_MEMBER_ID,
  OPENBOT_MEMORY_REVIEW_INTERVALS,
  OPENBOT_SKILL_LEARNING_MODES,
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
import {
  type ChannelMessage,
  type ConversationMessage,
  isMessageReaction,
  type RoutineSchedule,
  unzipSync,
  zipSync,
} from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpBody, HttpClient } from "effect/http";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const MANIFEST_NAME = "openbot-instance.json";
const SERVER_PREFERENCES_NAME = "server-preferences.json";
const FORMAT_NAME = "openbot-instance-transfer";
const FORMAT_VERSION = 1;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_PER_AGENT = 500;
const REMOTE_COPY_TIMEOUT_MS = 120_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", ".t3", ".bud"]);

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
  readonly memories: ReadonlyArray<string>;
  readonly routines: ReadonlyArray<ManifestRoutine>;
  readonly messagesFile?: string | null | undefined;
  readonly messageCount?: number | undefined;
}

interface ManifestWorkflow {
  readonly title: string;
  readonly graph: unknown;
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
  readonly settings: {
    readonly sidebarFolders: ReadonlyArray<ManifestSidebarFolder>;
  } | null;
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
  readonly sidebarFolders?: ReadonlyArray<ManifestSidebarFolder> | undefined;
  readonly sidebarOrder?:
    | ReadonlyArray<{ readonly kind: "agent" | "channel"; readonly key: string }>
    | undefined;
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
      },
      ...(pinned !== undefined ? { pinned } : {}),
    });
  }
  return out;
};

const exportBotHistoryForArchive = (
  channels: OpenBotChannels["Service"],
  botId: string,
  agentKeyById: ReadonlyMap<string, string>,
  fallbackIso: string,
): SerializedHistoryThread[] => {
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
        },
        ...(pinned !== undefined ? { pinned } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
};

const parseHistoryFile = (
  bytes: Uint8Array | undefined,
  fallbackIso: string,
): SerializedHistoryThread[] => {
  if (!bytes) return [];
  try {
    const parsed = parseJsonUnknown(new TextDecoder().decode(bytes));
    if (!isRecord(parsed) || !Array.isArray(parsed.threads)) return [];
    const threads: SerializedHistoryThread[] = [];
    for (const rawThread of parsed.threads) {
      if (!isRecord(rawThread) || !Array.isArray(rawThread.messages)) continue;
      const messages: SerializedHistoryMessage[] = [];
      for (const rawMsg of rawThread.messages) {
        if (!isRecord(rawMsg) || typeof rawMsg.id !== "string" || typeof rawMsg.text !== "string") {
          continue;
        }
        const createdAt =
          typeof rawMsg.createdAt === "string" && rawMsg.createdAt.length > 0
            ? rawMsg.createdAt
            : fallbackIso;
        messages.push({
          id: rawMsg.id,
          author: normalizeAuthor(rawMsg.author),
          text: rawMsg.text,
          createdAt,
          status: normalizeStatus(rawMsg.status),
          ...(typeof rawMsg.itemType === "string" ? { itemType: rawMsg.itemType } : {}),
          ...(normalizeSource(rawMsg.source) !== undefined
            ? { source: normalizeSource(rawMsg.source) }
            : {}),
          ...(typeof rawMsg.senderAgentKey === "string"
            ? { senderAgentKey: rawMsg.senderAgentKey }
            : {}),
          ...(typeof rawMsg.replyToMessageId === "string" || rawMsg.replyToMessageId === null
            ? { replyToMessageId: rawMsg.replyToMessageId }
            : {}),
          ...(typeof rawMsg.reaction === "string" && isMessageReaction(rawMsg.reaction)
            ? { reaction: rawMsg.reaction }
            : {}),
        });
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
    return threads;
  } catch {
    return [];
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
    return {
      ...(isSkillLearningMode(parsed.openbotSkillLearning)
        ? { openbotSkillLearning: parsed.openbotSkillLearning }
        : {}),
      ...(isMemoryReviewInterval(parsed.openbotMemoryReviewInterval)
        ? { openbotMemoryReviewInterval: parsed.openbotMemoryReviewInterval }
        : {}),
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
    const manifestAgents: ManifestAgent[] = [];

    for (const bot of chosenBots) {
      const key = agentKeyById.get(bot.id)!;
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

      let historyFile: string | null = null;
      let historyThreadCount = 0;
      if (input.includeHistory === true) {
        const historyThreads = exportBotHistoryForArchive(channels, bot.id, agentKeyById, nowIso);
        if (historyThreads.length > 0) {
          historyFile = `agents/${key}/history.json`;
          historyThreadCount = historyThreads.length;
          const payload: SerializedHistoryFile = { threads: historyThreads };
          archiveEntries[historyFile] = new TextEncoder().encode(encodeJsonUnknown(payload));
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
        ...(historyFile !== null ? { historyFile, historyThreadCount } : {}),
      });
    }

    const shouldExportChannelMessages =
      input.includeChannels && input.includeChannelMessages !== false;
    const usedChannelKeys = new Set<string>();
    const channelKeyById = new Map<string, string>();
    const manifestChannels: ManifestChannel[] = [];
    if (input.includeChannels) {
      for (const summary of channels.service.store.list(viewer.id || OPENBOT_LOCAL_MEMBER_ID)) {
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
        const chRoutines: ManifestRoutine[] = channels.routines.list(channel.id).map((r) => ({
          name: r.name,
          instruction: r.instruction,
          active: r.active,
          timezone: r.timezone,
          schedule: r.trigger.schedule,
        }));

        let messagesFile: string | null = null;
        let messageCount = 0;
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
        }

        manifestChannels.push({
          key,
          name: channel.name,
          title: channel.title,
          instructions: channel.instructions,
          memberKeys,
          leadKey,
          memories: chMemories,
          routines: chRoutines,
          ...(messagesFile !== null ? { messagesFile, messageCount } : {}),
        });
      }
    }

    const manifestWorkflows: ManifestWorkflow[] = [];
    if (input.includeWorkflows) {
      const list = yield* channels.workflows.runtime.list().pipe(Effect.orElseSucceed(() => []));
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

    const sidebarSnapshot = exportSidebarLayout(channels, agentKeyById, channelKeyById);
    const settingsBlock: InstanceManifest["settings"] = input.includeSettings
      ? { sidebarFolders: sidebarSnapshot.sidebarFolders }
      : null;

    let serverPreferencesFile: string | null = null;
    if (input.includeServerPreferences === true) {
      let openbotSkillLearning: ExportedServerPreferences["openbotSkillLearning"];
      let openbotMemoryReviewInterval: ExportedServerPreferences["openbotMemoryReviewInterval"];
      if (Option.isSome(serverSettingsOption)) {
        const currentSettings = yield* serverSettingsOption.value.getSettings.pipe(
          Effect.orElseSucceed(() => null),
        );
        if (currentSettings) {
          openbotSkillLearning = currentSettings.openbotSkillLearning;
          openbotMemoryReviewInterval = currentSettings.openbotMemoryReviewInterval;
        }
      }
      const serverPrefs: ExportedServerPreferences = {
        ...(openbotSkillLearning !== undefined ? { openbotSkillLearning } : {}),
        ...(openbotMemoryReviewInterval !== undefined ? { openbotMemoryReviewInterval } : {}),
        sidebarFolders: sidebarSnapshot.sidebarFolders,
        sidebarOrder: sidebarSnapshot.sidebarOrder,
      };
      serverPreferencesFile = SERVER_PREFERENCES_NAME;
      archiveEntries[SERVER_PREFERENCES_NAME] = new TextEncoder().encode(
        encodeJsonUnknown(serverPrefs),
      );
    }

    const manifest: InstanceManifest = {
      format: FORMAT_NAME,
      version: FORMAT_VERSION,
      appVersion: "t3-code",
      exportedAt: nowIso,
      exporter: viewer.id || OPENBOT_LOCAL_MEMBER_ID,
      agents: manifestAgents,
      channels: manifestChannels,
      workflows: manifestWorkflows,
      settings: settingsBlock,
      ...(serverPreferencesFile !== null ? { serverPreferencesFile } : {}),
    };

    archiveEntries[MANIFEST_NAME] = new TextEncoder().encode(encodeJsonUnknown(manifest));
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
      fileName: `openbot-instance-${stamp}.zip`,
      warnings,
    };
  });

  const parseArchive = Effect.fn("OpenBot.transferParseArchive")(function* (bytes: Uint8Array) {
    if (bytes.byteLength > MAX_ARCHIVE_BYTES) {
      return yield* failed("Archive exceeds the 64 MiB transfer limit.");
    }
    const unzipped = yield* Effect.try({
      try: () => unzipSync(bytes),
      catch: () => failed("Could not read ZIP archive."),
    });
    const manifestRaw = unzipped[MANIFEST_NAME];
    if (!manifestRaw) {
      return yield* failed("Archive is missing openbot-instance.json.");
    }
    const parsed = yield* Effect.try({
      try: () =>
        parseJsonUnknown(new TextDecoder().decode(manifestRaw)) as Partial<InstanceManifest>,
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
      exporter: typeof parsed.exporter === "string" ? parsed.exporter : null,
      agents: Array.isArray(parsed.agents) ? parsed.agents : [],
      channels: Array.isArray(parsed.channels) ? parsed.channels : [],
      workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
      settings: parsed.settings ?? null,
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
    const createdChannelIdByKey = new Map<string, string>();
    let importedWorkflows = 0;
    let importedChannelMessages = 0;
    let importedHistoryThreads = 0;
    let appliedServerPreferences = false;

    for (const agent of manifest.agents) {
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
        for (const [entryName, bytes] of Object.entries(files)) {
          if (!entryName.startsWith(prefix)) continue;
          const rel = entryName.slice(prefix.length);
          if (!isSafeRelPath(rel)) {
            warnings.push(`Skipped unsafe path: ${entryName}`);
            continue;
          }
          const target = path.join(bot.workspacePath, rel);
          yield* fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(Effect.ignore);
          yield* fs.writeFile(target, bytes).pipe(Effect.ignore);
        }
      }

      for (const mem of agent.memories) {
        yield* Effect.try({
          try: () => channels.botMemories.createWithInclusion(bot.id, mem.text, mem.inclusion),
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

    // Restore bot DM conversation history after all selected agents have new IDs so cross-bot references remap cleanly.
    if (input.includeHistory) {
      const db = channels.database.connection;
      const hasAgentThreads = tableExists(channels, "projection_agent_threads");
      const insertThread = db.prepare(
        "INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence) VALUES (?, ?, ?, NULL, ?, ?, 0)",
      );
      const insertAgentThread = hasAgentThreads
        ? db.prepare(
            "INSERT INTO projection_agent_threads (thread_id, agent_id, legacy_task_id, origin, title, title_source, outcome, error, created_at, updated_at, archived_at, last_event_sequence) VALUES (?, ?, NULL, ?, ?, ?, 'completed', NULL, ?, ?, ?, 0)",
          )
        : null;
      const insertMessage = db.prepare(
        "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence, group_start, group_first, group_id, turn_rank) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0)",
      );

      for (const agent of manifest.agents) {
        const botId = createdAgentIdByKey.get(agent.key);
        if (!botId) continue;
        const historyPath = agent.historyFile ?? `agents/${agent.key}/history.json`;
        if (!isSafeRelPath(historyPath)) continue;
        const historyThreads = parseHistoryFile(files[historyPath], nowIso);
        for (const thread of historyThreads) {
          const newThreadId = `imported-dm-${yield* random.uuidV4()}`;
          const messageIdMap = new Map<string, string>();
          const preparedMessages: Array<{
            readonly messageId: string;
            readonly author: ConversationMessage["author"];
            readonly status: ConversationMessage["status"];
            readonly itemType: string | null;
            readonly createdAt: string;
            readonly ordinal: number;
            readonly messageJson: string;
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
            };
            preparedMessages.push({
              messageId: newMsgId,
              author: messageObj.author,
              status: messageObj.status,
              itemType: messageObj.itemType ?? null,
              createdAt: messageObj.createdAt,
              ordinal: index + 1,
              messageJson: encodeJsonUnknown(messageObj),
            });
          }

          if (preparedMessages.length === 0) continue;
          const inserted = yield* Effect.try({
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

      for (const memText of ch.memories) {
        yield* Effect.try({
          try: () => channels.service.createMemory({ channelId: newChannel.id, text: memText }),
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

      if (input.includeChannelMessages) {
        const messagesPath = ch.messagesFile ?? `channels/${ch.key}/messages.json`;
        if (isSafeRelPath(messagesPath)) {
          const serializedMessages = parseChannelMessagesFile(files[messagesPath], nowIso);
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
      }
    }

    if (input.includeWorkflows) {
      for (const wf of manifest.workflows) {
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

    let restoredSidebar = false;
    if (input.includeSettings && manifest.settings && manifest.settings.sidebarFolders.length > 0) {
      yield* restoreSidebarFolders(
        manifest.settings.sidebarFolders,
        createdAgentIdByKey,
        createdChannelIdByKey,
      );
      restoredSidebar = true;
    }

    if (input.includeServerPreferences) {
      const prefsPath = manifest.serverPreferencesFile ?? SERVER_PREFERENCES_NAME;
      const serverPrefs = isSafeRelPath(prefsPath)
        ? parseServerPreferencesFile(files[prefsPath])
        : null;
      if (serverPrefs) {
        let anyApplied = false;
        if (
          Option.isSome(serverSettingsOption) &&
          (serverPrefs.openbotSkillLearning !== undefined ||
            serverPrefs.openbotMemoryReviewInterval !== undefined)
        ) {
          const patch = {
            ...(serverPrefs.openbotSkillLearning !== undefined
              ? { openbotSkillLearning: serverPrefs.openbotSkillLearning }
              : {}),
            ...(serverPrefs.openbotMemoryReviewInterval !== undefined
              ? { openbotMemoryReviewInterval: serverPrefs.openbotMemoryReviewInterval }
              : {}),
          };
          const updated = yield* serverSettingsOption.value.updateSettings(patch).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (updated) {
            anyApplied = true;
          } else {
            warnings.push("Could not restore OpenBot server preferences.");
          }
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
            const built = yield* buildExportArchive(input, viewer);
            const token = yield* random.uuidV4();
            exportsByToken.set(token, { owner, bytes: built.bytes });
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
            const { manifest, files: unzipped } = yield* parseArchive(full);

            const existingNames = new Set(
              channels.bots.all().map((b) => b.name.trim().toLowerCase()),
            );

            const nowIso = DateTime.formatIso(yield* DateTime.now);
            let historyThreadCount = 0;
            const previewAgents: OpenBotTransferPreviewAgent[] = manifest.agents.map((a) => {
              const historyPath = a.historyFile ?? `agents/${a.key}/history.json`;
              const count =
                typeof a.historyThreadCount === "number"
                  ? a.historyThreadCount
                  : isSafeRelPath(historyPath) && unzipped[historyPath]
                    ? parseHistoryFile(unzipped[historyPath], nowIso).length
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
              const messagesPath = c.messagesFile ?? `channels/${c.key}/messages.json`;
              const count =
                typeof c.messageCount === "number"
                  ? c.messageCount
                  : isSafeRelPath(messagesPath) && unzipped[messagesPath]
                    ? parseChannelMessagesFile(unzipped[messagesPath], nowIso).length
                    : 0;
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
              isSafeRelPath(prefsPath) && parseServerPreferencesFile(unzipped[prefsPath]) !== null;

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
            return yield* applyArchive(
              pending.manifest,
              pending.files,
              {
                agentKeys: input.agentKeys,
                channelKeys: input.channelKeys,
                includeChannelMessages: input.includeChannelMessages !== false,
                includeHistory: input.includeHistory !== false,
                includeWorkflows: input.includeWorkflows,
                includeSettings: input.includeSettings,
                includeServerPreferences: input.includeServerPreferences === true,
                timezone: input.timezone,
              },
              viewer,
            );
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
