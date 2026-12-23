// T3's DeliveryRunner drains both channel and teammate deliveries into persisted thread turns.
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import { isTeammateRequest, STORAGE_LIMITS, WORKFLOW_ASSET_TYPES, type AttachmentSummary, type ConversationMessageSender } from "@openbot/contracts/ipc";
import type { QueueDelivery, QueueDeliveryStatus, QueuedMessageReceipt } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { OpenBotDatabase } from "./openbot-database";
import { StoredStateFailure } from "./stored-state-effects";

export interface UsageLimitContinuation {
  turnId: string;
  workSteps: string;
  previousTurnIds: string[];
  recapSent?: true;
}

export interface DeliveryContext {
  localScript?: true;
  continuesWait?: true;
  resumeAfterUsageLimit?: UsageLimitContinuation;
  delivery: QueueDelivery;
  managedAttachments: Array<AttachmentSummary & { path: string }>;
  voiceMessage?: AttachmentSummary & { path: string };
  channelId?: string;
  taskId?: string;
  senderTaskId?: string;
  senderChannelId?: string;
  sourceTurnId?: string;
  senderMember?: ConversationMessageSender;
  restartedResult?: true;
  restartedTurnId?: string;
}

export interface CommittedChannelAttachments {
  text: string;
  attachments: AttachmentSummary[];
  accept: Effect.Effect<void>;
  revert: Effect.Effect<void, StoredStateFailure>;
}

interface EnqueueInput {
  localScript?: true;
  continuesWait?: true;
  channelId?: string;
  taskId?: string;
  senderTaskId?: string;
  senderChannelId?: string;
  sourceTurnId?: string;
  sender: QueueDelivery["sender"];
  recipientAgentIds: string[];
  text: string;
  replyToMessageId?: string | null;
  expectsReply?: boolean | undefined;
  draftIds?: string[];
  sourcePaths?: string[];
  managedAttachments?: Array<AttachmentSummary & { path: string }>;
  idempotencyKey?: string;
}

interface StoredDelivery {
  context: DeliveryContext;
  idempotencyKey: string | null;
  sourcePaths: string[];
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS t3_mailbox_deliveries (
  delivery_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  channel_id TEXT,
  idempotency_key TEXT,
  queue_order INTEGER NOT NULL,
  delivery_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS t3_mailbox_deliveries_key ON t3_mailbox_deliveries(idempotency_key);
CREATE INDEX IF NOT EXISTS t3_mailbox_deliveries_agent ON t3_mailbox_deliveries(agent_id, queue_order);
CREATE INDEX IF NOT EXISTS t3_mailbox_status ON t3_mailbox_deliveries(json_extract(delivery_json, '$.context.delivery.status'), queue_order);
CREATE TABLE IF NOT EXISTS t3_channel_attachments (
  attachment_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  summary_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS t3_channel_attachments_path ON t3_channel_attachments(path);`;

type ChannelUpload = AttachmentSummary & { path: string };

const failure = (cause: unknown) => new StoredStateFailure({ cause });

const IMPORTED_ATTACHMENT_PREFIX = "openbot-imported-";

const IMAGE_MIME_EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/heic": ".heic",
  "image/heif": ".heif",
};

const FILE_MIME_EXTENSIONS: Record<string, string> = {
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/markdown": ".md",
  "application/json": ".json",
};

const EXTENSION_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".md": "text/markdown",
  ".json": "application/json",
};

const safeAttachmentExtension = (name: string, mimeType: string): string => {
  const normalizedMime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalizedMime.startsWith("image/")) {
    const mapped = IMAGE_MIME_EXTENSIONS[normalizedMime];
    if (mapped) return mapped;
  }
  const rawExt = extname(name).toLowerCase();
  if (rawExt !== ".part" && /^\.[a-z0-9]{1,10}$/u.test(rawExt)) {
    return rawExt;
  }
  if (normalizedMime.startsWith("image/")) return ".png";
  return FILE_MIME_EXTENSIONS[normalizedMime] ?? ".bin";
};

const inferMimeType = (name: string, explicitMimeType?: string): string => {
  const trimmed = explicitMimeType?.trim();
  if (trimmed) return trimmed;
  return EXTENSION_MIME_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
};

const previewKindForMime = (mimeType: string): AttachmentSummary["previewKind"] => {
  const normalized = mimeType.toLowerCase();
  if (normalized.startsWith("image/")) return "image";
  if (normalized === "application/pdf") return "pdf";
  if (normalized.startsWith("text/")) return "text";
  return "none";
};

const sanitizeAttachmentName = (rawName: string): string => {
  const base = basename(rawName.trim()).replace(/[\p{Cc}\\/]+/gu, "_").trim();
  if (!base || base === "." || base === "..") return "attachment";
  return base;
};

export class MailboxStore {
  readonly #database: OpenBotDatabase;
  readonly #listeners = new Set<() => void>();
  #ready = false;

  constructor(database: OpenBotDatabase) {
    this.#database = database;
  }

  /** Called after each change, so a runner can drain new work. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #db() {
    const db = this.#database.connection;
    if (!this.#ready) {
      db.exec(SCHEMA);
      this.#ready = true;
    }
    return db;
  }

  #rows(where: string, ...values: Array<string | number>): StoredDelivery[] {
    return this.#db()
      .prepare(`SELECT delivery_json FROM t3_mailbox_deliveries ${where} ORDER BY queue_order, delivery_id`)
      .all(...values)
      .map((row) => JSON.parse(String(row.delivery_json)) as StoredDelivery);
  }

  #write(stored: StoredDelivery, order?: number): void {
    const delivery = stored.context.delivery;
    this.#db()
      .prepare(
        `INSERT INTO t3_mailbox_deliveries VALUES (?, ?, ?, ?, COALESCE(?, (SELECT COALESCE(MAX(queue_order), 0) + 1 FROM t3_mailbox_deliveries)), ?)
         ON CONFLICT(delivery_id) DO UPDATE SET queue_order = COALESCE(?, queue_order), delivery_json = excluded.delivery_json`,
      )
      .run(
        delivery.id,
        delivery.recipientAgentId,
        stored.context.channelId ?? null,
        stored.idempotencyKey,
        order ?? null,
        JSON.stringify(stored),
        order ?? null,
      );
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  #stored(deliveryId: string): StoredDelivery | undefined {
    return this.#rows("WHERE delivery_id = ?", deliveryId)[0];
  }

  #receipt(stored: readonly StoredDelivery[]): QueuedMessageReceipt {
    return {
      messageId: stored[0]?.context.delivery.messageId ?? "",
      deliveries: stored.map(({ context: { delivery } }) => ({
        id: delivery.id,
        recipientAgentId: delivery.recipientAgentId,
        status: delivery.status,
        position: delivery.position,
      })),
    };
  }

  enqueue = Effect.fn("MailboxStore.enqueue")(function* (
    this: MailboxStore,
    input: EnqueueInput,
  ): Effect.fn.Return<QueuedMessageReceipt, StoredStateFailure> {
    return yield* Effect.try({
      try: () => {
        if (input.idempotencyKey) {
          const existing = this.#rows("WHERE idempotency_key = ?", input.idempotencyKey);
          if (existing.length > 0) return this.#receipt(existing);
        }
        const recipients = [...new Set(input.recipientAgentIds)];
        if (recipients.length === 0) throw new Error(sourceText("error.backend.recipientRequired"));
        const messageId = randomUUID();
        const createdAt = new Date().toISOString();
        const draftIds = input.draftIds ?? [];
        const resolvedDraftUploads: ChannelUpload[] = [];
        const claimedDrafts = draftIds.length > 0 ? this.channelUploads(draftIds) : [];
        const draftById = new Map<string, ChannelUpload>();
        if (claimedDrafts.length > 0) {
          const insert = this.#db().prepare(
            "INSERT OR REPLACE INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)",
          );
          for (const upload of claimedDrafts) {
            const { path, ...summary } = upload;
            insert.run(summary.id, path, JSON.stringify(summary));
            draftById.set(upload.id, upload);
            resolvedDraftUploads.push(upload);
          }
        }
        for (const draftId of draftIds) {
          if (draftById.has(draftId)) continue;
          const existing = this.#upload("attachment_id", draftId);
          if (existing) {
            draftById.set(existing.id, existing);
            resolvedDraftUploads.push(existing);
          }
        }
        const sourcePaths = [
          ...new Set([
            ...resolvedDraftUploads.map((upload) => upload.path),
            ...(input.sourcePaths ?? []),
          ]),
        ];
        const managedAttachments: Array<AttachmentSummary & { path: string }> = [];
        const seenAttachmentIds = new Set<string>();
        for (const upload of [...(input.managedAttachments ?? []), ...resolvedDraftUploads]) {
          if (seenAttachmentIds.has(upload.id)) continue;
          seenAttachmentIds.add(upload.id);
          managedAttachments.push(upload);
        }
        for (const sourcePath of input.sourcePaths ?? []) {
          const existing = this.#upload("path", sourcePath);
          if (existing && !seenAttachmentIds.has(existing.id)) {
            seenAttachmentIds.add(existing.id);
            managedAttachments.push(existing);
          }
        }
        const stored = recipients.map((recipientAgentId): StoredDelivery => {
          const delivery: QueueDelivery = {
            id: randomUUID(),
            messageId,
            recipientAgentId,
            sender: input.sender,
            text: input.text,
            attachments: managedAttachments.map(({ path: _path, ...summary }) => summary),
            replyToMessageId: input.replyToMessageId ?? null,
            status: "queued",
            position: null,
            turnId: null,
            error: null,
            createdAt,
            ...(input.expectsReply === undefined ? {} : { expectsReply: input.expectsReply }),
          };
          return {
            context: {
              delivery,
              managedAttachments,
              ...(input.channelId ? { channelId: input.channelId } : {}),
              ...(input.taskId ? { taskId: input.taskId } : {}),
              ...(input.localScript ? { localScript: true as const } : {}),
              ...(input.continuesWait ? { continuesWait: true as const } : {}),
              ...(input.senderTaskId ? { senderTaskId: input.senderTaskId } : {}),
              ...(input.senderChannelId ? { senderChannelId: input.senderChannelId } : {}),
              ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
            },
            idempotencyKey: input.idempotencyKey ?? null,
            sourcePaths,
          };
        });
        for (const delivery of stored) this.#write(delivery);
        this.#changed();
        return this.#receipt(stored);
      },
      catch: failure,
    });
  });

  getDelivery(deliveryId: string): DeliveryContext | null {
    return this.#stored(deliveryId)?.context ?? null;
  }

  deliveryForKey(key: string): DeliveryContext | null {
    return this.#rows("WHERE idempotency_key = ?", key)[0]?.context ?? null;
  }

  receivedMessage(agentId: string, messageId: string): DeliveryContext | undefined {
    return this.#rows("WHERE channel_id IS NULL AND agent_id = ? AND json_extract(delivery_json, '$.context.delivery.messageId') = ?", agentId, messageId)[0]?.context;
  }

  activeRequest(agentId: string, threadId: string, requesterId: string): DeliveryContext | undefined {
    return this.#rows(
      "WHERE channel_id IS NULL AND agent_id = ? AND json_extract(delivery_json, '$.context.delivery.status') = 'running' AND json_extract(delivery_json, '$.context.taskId') = ?",
      agentId, threadId,
    ).find(({ context: { delivery } }) =>
      isTeammateRequest(delivery) && delivery.sender.kind === "agent" && delivery.sender.agentId === requesterId
    )?.context;
  }

  queuedDeliveryIds(agentId: string): string[] {
    return this.#rows("WHERE agent_id = ?", agentId)
      .filter(({ context }) => context.delivery.status === "queued")
      .map(({ context }) => context.delivery.id);
  }

  /** Every queued delivery, oldest first. */
  queued(): DeliveryContext[] {
    return this.#rows("WHERE json_extract(delivery_json, '$.context.delivery.status') = 'queued'")
      .map(({ context }) => context);
  }

  /** Deliveries a runner took and did not see end, oldest first. */
  unfinished(): DeliveryContext[] {
    return this.#rows("WHERE json_extract(delivery_json, '$.context.delivery.status') IN ('starting', 'running')")
      .map(({ context }) => context);
  }

  #chatRequest: DeliveryContext | undefined;

  // T3 owns direct chat messages. Expose the live request to AgentWaits, keeping only
  // its routing information in the mailbox after an open wait has copied the text.
  withChatRequest<T extends { success: boolean } | null>(request: DeliveryContext, handle: () => T): T {
    this.#chatRequest = request;
    try {
      const result = handle();
      if (result?.success && !this.#stored(request.delivery.id)) {
        const context = { ...request, delivery: { ...request.delivery, text: "" } };
        this.#write({ context, idempotencyKey: null, sourcePaths: [] });
      }
      return result;
    } finally {
      this.#chatRequest = undefined;
    }
  }

  findDeliveriesByTurn(agentId: string, turnId: string): DeliveryContext[] {
    const matches = ({ delivery }: DeliveryContext) => delivery.recipientAgentId == agentId && delivery.turnId == turnId;
    const running = this.unfinished().filter(matches);
    if (this.#chatRequest && matches(this.#chatRequest)) running.push(this.#chatRequest);
    return running;
  }

  taskIdForDelivery(deliveryId: string): string | null {
    return this.getDelivery(deliveryId)?.taskId ?? null;
  }

  sourcePaths(deliveryId: string): string[] {
    return this.#stored(deliveryId)?.sourcePaths ?? [];
  }

  setStatus(
    deliveryId: string,
    status: QueueDeliveryStatus,
    details: { turnId?: string | null; error?: string | null; taskId?: string } = {},
  ): void {
    const stored = this.#stored(deliveryId);
    if (!stored) return;
    const delivery = stored.context.delivery;
    this.#write({
      ...stored,
      context: {
        ...stored.context,
        ...(details.taskId ? { taskId: details.taskId } : {}),
        delivery: {
          ...delivery,
          status,
          turnId: details.turnId === undefined ? delivery.turnId : details.turnId,
          error: details.error === undefined ? delivery.error : details.error,
        },
      },
    });
    this.#changed();
  }

  reorderQueue = Effect.fn("MailboxStore.reorderQueue")(function* (
    this: MailboxStore,
    agentId: string,
    deliveryIds: string[],
  ): Effect.fn.Return<void, StoredStateFailure> {
    yield* Effect.try({
      try: () => {
        const queued = this.queuedDeliveryIds(agentId);
        const order = [...deliveryIds.filter((id) => queued.includes(id)), ...queued.filter((id) => !deliveryIds.includes(id))];
        const first = this.#db()
          .prepare("SELECT COALESCE(MIN(queue_order), 1) AS first FROM t3_mailbox_deliveries WHERE agent_id = ?")
          .get(agentId);
        const start = Number(first?.first ?? 1) - order.length;
        order.forEach((id, index) => {
          const stored = this.#stored(id);
          if (stored) this.#write(stored, start + index);
        });
      },
      catch: failure,
    });
  });

  cancel = Effect.fn("MailboxStore.cancel")(function* (
    this: MailboxStore,
    agentId: string,
    deliveryId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    yield* Effect.try({ try: () => this.cancelNow(agentId, deliveryId), catch: failure });
  });

  cancelNow(agentId: string, deliveryId: string): void {
    const stored = this.#stored(deliveryId);
    if (!stored || stored.context.delivery.recipientAgentId !== agentId)
      throw new Error(sourceText("error.backend.queuedMessageNotFound"));
    if (stored.context.delivery.status !== "queued") throw new Error(sourceText("error.backend.cancelQueuedOnly"));
    this.setStatus(deliveryId, "cancelled");
  }

  #upload(where: string, value: string): ChannelUpload | null {
    const row = this.#db()
      .prepare(`SELECT path, summary_json FROM t3_channel_attachments WHERE ${where} = ?`)
      .get(value);
    if (!row) return null;
    return { ...(JSON.parse(String(row.summary_json)) as AttachmentSummary), path: String(row.path) };
  }

  resolveAttachment = Effect.fn("MailboxStore.resolveAttachment")(function* (
    this: MailboxStore,
    id: string,
  ): Effect.fn.Return<{ path: string; mimeType: string; name: string } | null, StoredStateFailure> {
    const upload = yield* Effect.try({ try: () => this.#upload("attachment_id", id), catch: failure });
    return upload && { path: upload.path, mimeType: upload.mimeType, name: upload.name };
  }).bind(this);

  keepWorkflowAsset = Effect.fn("MailboxStore.keepWorkflowAsset")(function* (
    this: MailboxStore,
    { path, ...summary }: ChannelUpload,
  ) {
    yield* Effect.try({
      try: () => this.#db()
        .prepare("INSERT INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)")
        .run(summary.id, path, JSON.stringify(summary)),
      catch: failure,
    });
  });

  forgetGeneratedPicture = Effect.fn("MailboxStore.forgetGeneratedPicture")(function* (
    this: MailboxStore,
    id: string,
    path: string,
  ) {
    return yield* Effect.try({
      try: () => this.#db()
        .prepare("DELETE FROM t3_channel_attachments WHERE attachment_id = ? AND path = ? AND attachment_id LIKE 'openbot-generated-%'")
        .run(id, path).changes === 1,
      catch: failure,
    });
  });

  workflowAssets = Effect.fn("MailboxStore.workflowAssets")(function* (this: MailboxStore) {
    return yield* Effect.try({
      try: () => this.#db()
        .prepare(`SELECT path, summary_json FROM t3_channel_attachments
          WHERE json_extract(summary_json, '$.mimeType') IN (SELECT value FROM json_each(?))
          ORDER BY rowid DESC LIMIT ?`)
        .all(JSON.stringify([...WORKFLOW_ASSET_TYPES]), STORAGE_LIMITS.files)
        .map((row): ChannelUpload => ({
          ...(JSON.parse(String(row.summary_json)) as AttachmentSummary),
          path: String(row.path),
        })),
      catch: failure,
    });
  });

  /** The files a delivery hands its bot: the uploads of the message it answers. */
  deliveryAttachments(deliveryId: string): AttachmentSummary[] {
    return this.attachmentsForPaths(this.sourcePaths(deliveryId));
  }

  attachmentsForPaths(paths: readonly string[]): AttachmentSummary[] {
    return paths.flatMap((path) => {
      const upload = this.#upload("path", path);
      if (!upload) return [];
      const { path: _path, ...summary } = upload;
      return [summary];
    });
  }

  /** The host claims a message's uploads before the send runs; this hands them to the message. */
  channelUploads: (draftIds: readonly string[]) => ChannelUpload[] = () => [];

  /** The host validates and copies agent source file paths into T3's attachment store. */
  channelSourceUploads: (
    sourcePaths: readonly string[],
    context: {
      readonly channelId: string;
      readonly messageId: string;
      readonly sender?: QueueDelivery["sender"];
    },
  ) => Effect.Effect<ChannelUpload[], StoredStateFailure> = () => Effect.succeed([]);

  commitChannelAttachments = Effect.fn("MailboxStore.commitChannelAttachments")(function* (
    this: MailboxStore,
    input: {
      channelId: string;
      messageId: string;
      text: string;
      draftIds: string[];
      sourcePaths?: string[];
      sender?: QueueDelivery["sender"];
      assertOpen?: () => void;
    },
  ): Effect.fn.Return<CommittedChannelAttachments, StoredStateFailure> {
    yield* Effect.try({
      try: () => {
        input.assertOpen?.();
      },
      catch: failure,
    });
    const resolvedDrafts = yield* Effect.try({
      try: () => {
        const claimed = this.channelUploads(input.draftIds);
        const byId = new Map<string, ChannelUpload>();
        const newlyInserted: ChannelUpload[] = [];
        for (const upload of claimed) {
          byId.set(upload.id, upload);
          newlyInserted.push(upload);
        }
        for (const id of input.draftIds) {
          if (byId.has(id)) continue;
          const existing = this.#upload("attachment_id", id);
          if (existing) byId.set(existing.id, existing);
        }
        return { uploads: [...byId.values()], newlyInserted };
      },
      catch: failure,
    });
    const sourceUploads: ChannelUpload[] = [];
    const missingPaths: string[] = [];
    yield* Effect.try({
      try: () => {
        for (const sourcePath of input.sourcePaths ?? []) {
          const existing = this.#upload("path", sourcePath);
          if (existing) sourceUploads.push(existing);
          else missingPaths.push(sourcePath);
        }
      },
      catch: failure,
    });
    const imported =
      missingPaths.length > 0
        ? yield* this.channelSourceUploads(missingPaths, {
            channelId: input.channelId,
            messageId: input.messageId,
            ...(input.sender !== undefined ? { sender: input.sender } : {}),
          })
        : [];
    const allUploads: ChannelUpload[] = [];
    const seen = new Set<string>();
    for (const upload of [...resolvedDrafts.uploads, ...sourceUploads, ...imported]) {
      if (seen.has(upload.id)) continue;
      seen.add(upload.id);
      allUploads.push(upload);
    }
    const inserted = [...resolvedDrafts.newlyInserted, ...imported];
    yield* Effect.try({
      try: () => {
        input.assertOpen?.();
        const insert = this.#db().prepare(
          "INSERT OR REPLACE INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)",
        );
        for (const { path, ...summary } of inserted) insert.run(summary.id, path, JSON.stringify(summary));
      },
      catch: failure,
    });
    return {
      text: input.text,
      attachments: allUploads.map(({ path: _path, ...summary }) => summary),
      accept: Effect.void,
      revert: Effect.try({
        try: () => {
          const remove = this.#db().prepare("DELETE FROM t3_channel_attachments WHERE attachment_id = ?");
          for (const upload of inserted) remove.run(upload.id);
        },
        catch: failure,
      }),
    };
  });

  deleteChannelMessageCopy = Effect.fn("MailboxStore.deleteChannelMessageCopy")(function* (
    this: MailboxStore,
    _channelId: string,
    _messageId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    // Agent chats are T3 threads; a channel message is never copied into them.
  });

  deleteChannelMessageCopies = Effect.fn("MailboxStore.deleteChannelMessageCopies")(function* (
    this: MailboxStore,
    _channelId: string,
    _messageIds: readonly string[] | "all",
    _commandPrefix?: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    // Agent chats are T3 threads; a channel message is never copied into them.
  });

  senderMember(messageId: string): ConversationMessageSender | undefined {
    const row = this.#rows("WHERE json_extract(delivery_json, '$.context.delivery.messageId') = ?", messageId)[0];
    return row?.context.senderMember;
  }

  deliveriesForMember(memberId: string): Array<{
    id: string;
    recipientAgentId: string;
    turnId: string | null;
    status: QueueDeliveryStatus;
    createdAt: string;
  }> {
    return this.#rows("")
      .filter((row) => row.context.senderMember?.id === memberId)
      .map(({ context: { delivery } }) => ({
        id: delivery.id,
        recipientAgentId: delivery.recipientAgentId,
        turnId: delivery.turnId ?? null,
        status: delivery.status,
        createdAt: delivery.createdAt,
      }));
  }

  prepareImportedAttachments = Effect.fn("MailboxStore.prepareImportedAttachments")(function* (
    this: MailboxStore,
    paths: readonly string[],
    inline: ReadonlyArray<{ name: string; bytes: Buffer; mimeType?: string }> = [],
  ): Effect.fn.Return<AttachmentSummary[], StoredStateFailure> {
    if (paths.length === 0 && inline.length === 0) return [];
    return yield* Effect.try({
      try: () => {
        const attachmentsDir = join(this.#database.userDataPath, "attachments");
        mkdirSync(attachmentsDir, { recursive: true });
        const db = this.#db();
        const insert = db.prepare(
          "INSERT OR REPLACE INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)",
        );
        const created: Array<{ id: string; path: string }> = [];
        const summaries: AttachmentSummary[] = [];
        try {
          for (const rawPath of paths) {
            const sourcePath = resolve(rawPath);
            const info = statSync(sourcePath);
            if (!info.isFile()) {
              throw new Error(`Attachment source is not a regular file: ${rawPath}`);
            }
            const name = sanitizeAttachmentName(basename(sourcePath));
            const mimeType = inferMimeType(name);
            const ext = safeAttachmentExtension(name, mimeType);
            const id = `${IMPORTED_ATTACHMENT_PREFIX}${randomUUID()}-${ext.slice(1)}`;
            const targetPath = join(attachmentsDir, `${id}${ext}`);
            copyFileSync(sourcePath, targetPath);
            const summary: AttachmentSummary = {
              id,
              name,
              mimeType,
              size: info.size,
              kind: mimeType.toLowerCase().startsWith("image/") ? "image" : "file",
              previewKind: previewKindForMime(mimeType),
              previewUrl: null,
            };
            insert.run(id, targetPath, JSON.stringify(summary));
            created.push({ id, path: targetPath });
            summaries.push(summary);
          }
          for (const item of inline) {
            const name = sanitizeAttachmentName(item.name);
            const mimeType = inferMimeType(name, item.mimeType);
            const ext = safeAttachmentExtension(name, mimeType);
            const id = `${IMPORTED_ATTACHMENT_PREFIX}${randomUUID()}-${ext.slice(1)}`;
            const targetPath = join(attachmentsDir, `${id}${ext}`);
            writeFileSync(targetPath, item.bytes);
            const summary: AttachmentSummary = {
              id,
              name,
              mimeType,
              size: item.bytes.byteLength,
              kind: mimeType.toLowerCase().startsWith("image/") ? "image" : "file",
              previewKind: previewKindForMime(mimeType),
              previewUrl: null,
            };
            insert.run(id, targetPath, JSON.stringify(summary));
            created.push({ id, path: targetPath });
            summaries.push(summary);
          }
          return summaries;
        } catch (error) {
          const remove = db.prepare("DELETE FROM t3_channel_attachments WHERE attachment_id = ?");
          for (const entry of created) {
            remove.run(entry.id);
            try {
              rmSync(entry.path, { force: true });
            } catch {
              // Ignore cleanup errors during rollback.
            }
          }
          throw error;
        }
      },
      catch: failure,
    });
  }).bind(this);

  discardDraft = Effect.fn("MailboxStore.discardDraft")(function* (
    this: MailboxStore,
    draftId: string,
  ): Effect.fn.Return<void, StoredStateFailure> {
    yield* Effect.try({
      try: () => {
        const existing = this.#upload("attachment_id", draftId);
        if (!existing) return;
        this.#db().prepare("DELETE FROM t3_channel_attachments WHERE attachment_id = ?").run(draftId);
        const attachmentsDir = resolve(join(this.#database.userDataPath, "attachments"));
        const resolvedPath = resolve(existing.path);
        if (
          draftId.startsWith(IMPORTED_ATTACHMENT_PREFIX) &&
          resolvedPath.startsWith(`${attachmentsDir}${sep}`)
        ) {
          rmSync(resolvedPath, { force: true });
        }
      },
      catch: failure,
    });
  }).bind(this);

  routineRunTurns(deliveryId: string): { turnIds: string[]; waiting: boolean } | null {
    const start = this.#stored(deliveryId)?.context;
    if (!start) return null;
    const isActive = (status: QueueDeliveryStatus) =>
      status === "queued" || status === "starting" || status === "running";
    if (!start.delivery.turnId) {
      return isActive(start.delivery.status) ? { turnIds: [], waiting: true } : null;
    }
    const agentId = start.delivery.recipientAgentId;
    const all = this.#rows("");
    const sourceTurnIdOf = (row: StoredDelivery): string | undefined => {
      if (row.context.sourceTurnId) return row.context.sourceTurnId;
      if (!row.idempotencyKey) return undefined;
      const parts = row.idempotencyKey.split(":");
      return parts.length >= 3 ? parts.at(-2) : undefined;
    };
    const deliveriesOf = new Map<string, DeliveryContext[]>();
    const answersTo = new Map<string, Map<string, DeliveryContext>>();
    const updatesByTurn = new Map<string, Map<string, DeliveryContext>>();
    const updatesByTask = new Map<string, Map<string, DeliveryContext>>();
    const messageRow = new Map<string, StoredDelivery>();
    const addList = <T>(map: Map<string, T[]>, key: string, value: T) => {
      const list = map.get(key);
      if (list) list.push(value);
      else map.set(key, [value]);
    };
    const addByMessage = (
      map: Map<string, Map<string, DeliveryContext>>,
      key: string,
      ctx: DeliveryContext,
    ) => {
      let bucket = map.get(key);
      if (!bucket) {
        bucket = new Map();
        map.set(key, bucket);
      }
      if (!bucket.has(ctx.delivery.messageId)) bucket.set(ctx.delivery.messageId, ctx);
    };
    for (const row of all) {
      const ctx = row.context;
      const msgId = ctx.delivery.messageId;
      if (!messageRow.has(msgId)) messageRow.set(msgId, row);
      addList(deliveriesOf, msgId, ctx);
      if (ctx.delivery.replyToMessageId) {
        addByMessage(answersTo, ctx.delivery.replyToMessageId, ctx);
      }
      if (ctx.delivery.sender.kind === "agent" && ctx.delivery.expectsReply === false) {
        const srcTurn = sourceTurnIdOf(row);
        if (srcTurn) {
          addByMessage(updatesByTurn, `${ctx.delivery.sender.agentId}:${srcTurn}`, ctx);
        } else if (ctx.senderTaskId) {
          addByMessage(updatesByTask, `${ctx.delivery.sender.agentId}:${ctx.senderTaskId}`, ctx);
        }
      }
    }
    const turns = new Set<string>([
      start.delivery.turnId,
      ...(start.resumeAfterUsageLimit?.previousTurnIds ?? []),
    ]);
    const taskIds = new Set<string>(start.taskId ? [start.taskId] : []);
    const read: Array<{ turnId: string; createdAt: string }> = [];
    const checked = new Set<string>();
    let waiting = isActive(start.delivery.status);
    let found = true;
    while (found) {
      found = false;
      for (const [msgId, row] of messageRow) {
        const request = row.context;
        if (
          checked.has(msgId) ||
          request.delivery.sender.kind !== "agent" ||
          request.delivery.sender.agentId !== agentId
        ) {
          continue;
        }
        if (request.delivery.expectsReply === false) continue;
        const srcTurn = sourceTurnIdOf(row);
        const matchesSource =
          srcTurn !== undefined
            ? turns.has(srcTurn)
            : request.senderTaskId !== undefined &&
              taskIds.has(request.senderTaskId) &&
              request.delivery.createdAt >= start.delivery.createdAt;
        if (!matchesSource) continue;
        checked.add(msgId);
        found = true;
        for (const sent of deliveriesOf.get(msgId) ?? []) {
          if (sent.delivery.recipientAgentId === agentId) continue;
          const teammate = sent.delivery.recipientAgentId;
          const teammateTurns = sent.delivery.turnId
            ? [sent.delivery.turnId, ...(sent.resumeAfterUsageLimit?.previousTurnIds ?? [])]
            : [];
          const answerMessageIds = new Set<string>();
          for (const [answerMsgId, answer] of answersTo.get(msgId) ?? []) {
            if (answer.delivery.sender.kind === "agent" && answer.delivery.sender.agentId === teammate) {
              answerMessageIds.add(answerMsgId);
            }
          }
          for (const turnId of teammateTurns) {
            for (const [updateMsgId] of updatesByTurn.get(`${teammate}:${turnId}`) ?? []) {
              if (deliveriesOf.get(updateMsgId)?.some((d) => d.delivery.recipientAgentId === agentId)) {
                answerMessageIds.add(updateMsgId);
              }
            }
          }
          if (sent.taskId) {
            for (const [updateMsgId, update] of updatesByTask.get(`${teammate}:${sent.taskId}`) ?? []) {
              if (
                update.delivery.createdAt >= sent.delivery.createdAt &&
                deliveriesOf.get(updateMsgId)?.some((d) => d.delivery.recipientAgentId === agentId)
              ) {
                answerMessageIds.add(updateMsgId);
              }
            }
          }
          if (
            answerMessageIds.size === 0 &&
            (isActive(sent.delivery.status) || sent.delivery.status === "completed")
          ) {
            waiting = true;
          }
          for (const answerMsgId of answerMessageIds) {
            for (const answer of deliveriesOf.get(answerMsgId) ?? []) {
              if (answer.delivery.recipientAgentId !== agentId) continue;
              if (isActive(answer.delivery.status)) waiting = true;
              if (
                answer.delivery.status !== "completed" ||
                !answer.delivery.turnId ||
                turns.has(answer.delivery.turnId)
              ) {
                continue;
              }
              if (answer.delivery.steeredAt !== undefined) continue;
              turns.add(answer.delivery.turnId);
              if (answer.taskId) taskIds.add(answer.taskId);
              for (const prev of answer.resumeAfterUsageLimit?.previousTurnIds ?? []) {
                turns.add(prev);
              }
              read.push({ turnId: answer.delivery.turnId, createdAt: answer.delivery.createdAt });
            }
          }
        }
      }
    }
    read.sort((first, second) => second.createdAt.localeCompare(first.createdAt));
    return { turnIds: [...read.map((entry) => entry.turnId), start.delivery.turnId], waiting };
  }

  deleteChannelData = Effect.fn("MailboxStore.deleteChannelData")(function* (
    this: MailboxStore,
    channelId: string,
    _threadIds: readonly string[] = [],
  ): Effect.fn.Return<void, StoredStateFailure> {
    yield* Effect.try({
      try: () => this.#db().prepare("DELETE FROM t3_mailbox_deliveries WHERE channel_id = ?").run(channelId),
      catch: failure,
    });
    this.#changed();
  });
}
