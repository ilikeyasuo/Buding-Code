import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotQueueAction,
  OpenBotQueueAttachment,
  OpenBotQueueItem,
  OpenBotQueueResult,
  OpenBotQueueSnapshot,
  OpenBotQueueSteerRefusalReason,
} from "@t3tools/contracts/openbotRuntime";
import type {
  AttachmentSummary,
  DeliveryContext,
  MailboxStore,
  OpenBotDatabase,
} from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import type { BotAgentTasks } from "./BotAgentTasks.ts";

const QUEUE_EDIT_HOLD_MS = 60_000;
const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface EditHold {
  readonly agentId: string;
  readonly deliveryId: string;
  readonly editId: string;
  readonly sessionId: string | null;
  readonly expiresAt: number;
}

export interface BotQueueControlsDeps {
  readonly database: OpenBotDatabase;
  readonly mailbox: MailboxStore;
  readonly agentTasks: BotAgentTasks;
  readonly isChannelDelivery: (deliveryId: string) => boolean;
  readonly scheduleDrain: (agentId: string) => void;
  readonly enforceAgentCapacity?: (
    agentId: string,
  ) => Effect.Effect<readonly string[], OpenBotChannelError>;
  readonly resolveActiveTurnId?: (agentId: string) => string | null;
  readonly isRoutineRunningTurn?: (agentId: string, turnId: string) => boolean;
  readonly interruptRunningTurn?: (input: {
    readonly agentId: string;
    readonly turnId: string;
  }) => Effect.Effect<boolean, OpenBotChannelError>;
  readonly steerRunningTurn: (input: {
    readonly agentId: string;
    readonly deliveryId: string;
    readonly text: string;
    readonly expectedTurnId?: string;
  }) => Effect.Effect<"accepted" | "rejected" | "uncertain", OpenBotChannelError>;
  readonly changed: () => void;
}

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

export const makeBotQueueControls = Effect.fn("OpenBot.queueControls")(function* (
  deps: BotQueueControlsDeps,
) {
  const clock = yield* Clock.Clock;
  const scope = yield* Effect.scope;
  const editHolds = new Map<string, EditHold>();
  const holdTimers = new Map<string, Fiber.Fiber<void, never>>();

  const cancelHoldTimer = (deliveryId: string) => {
    const timer = holdTimers.get(deliveryId);
    if (!timer) return Effect.void;
    holdTimers.delete(deliveryId);
    return Fiber.interrupt(timer).pipe(Effect.ignore);
  };

  const clearHold = (deliveryId: string) => {
    editHolds.delete(deliveryId);
    return cancelHoldTimer(deliveryId);
  };

  const scheduleHoldTimer = Effect.fn("BotQueueControls.scheduleHoldTimer")(function* (
    deliveryId: string,
    editId: string,
    agentId: string,
  ) {
    yield* cancelHoldTimer(deliveryId);
    const fiber = yield* Effect.forkIn(
      Effect.sleep(Duration.millis(QUEUE_EDIT_HOLD_MS)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            const active = editHolds.get(deliveryId);
            if (active?.editId !== editId) return;
            editHolds.delete(deliveryId);
            holdTimers.delete(deliveryId);
            deps.changed();
            deps.scheduleDrain(agentId);
          }),
        ),
      ),
      scope,
    );
    holdTimers.set(deliveryId, fiber);
  });

  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      [...holdTimers.values()],
      (fiber) => Fiber.interrupt(fiber).pipe(Effect.ignore),
      {
        discard: true,
      },
    ).pipe(Effect.andThen(Effect.sync(() => holdTimers.clear()))),
  );

  const pruneExpiredHolds = (nowMs: number) => {
    for (const [deliveryId, hold] of editHolds) {
      if (hold.expiresAt <= nowMs) {
        editHolds.delete(deliveryId);
        deps.scheduleDrain(hold.agentId);
      }
    }
  };

  const clearHoldsForSession = Effect.fn("BotQueueControls.clearHoldsForSession")(function* (
    sessionId: string,
  ) {
    const matching = [...editHolds.values()].filter((hold) => hold.sessionId === sessionId);
    if (matching.length === 0) return;
    const agents = new Set<string>();
    for (const hold of matching) {
      yield* clearHold(hold.deliveryId);
      agents.add(hold.agentId);
    }
    deps.changed();
    for (const agentId of agents) {
      deps.scheduleDrain(agentId);
    }
  });

  const clearHoldsForAgent = Effect.fn("BotQueueControls.clearHoldsForAgent")(function* (
    agentId: string,
  ) {
    const matching = [...editHolds.values()].filter((hold) => hold.agentId === agentId);
    if (matching.length === 0) return;
    for (const hold of matching) {
      yield* clearHold(hold.deliveryId);
    }
    deps.changed();
    deps.scheduleDrain(agentId);
  });

  const isEditing = (deliveryId: string, nowMs = clock.currentTimeMillisUnsafe()): boolean => {
    pruneExpiredHolds(nowMs);
    return editHolds.has(deliveryId);
  };

  const resolveActiveTurnId = (agentId: string): string | null => {
    const fromDep = deps.resolveActiveTurnId?.(agentId);
    if (fromDep) return fromDep;
    const running = deps.mailbox
      .unfinished()
      .find(
        (ctx) =>
          ctx.delivery.recipientAgentId === agentId &&
          ctx.delivery.status === "running" &&
          ctx.delivery.turnId !== null,
      );
    return running?.delivery.turnId ?? null;
  };

  const toQueueAttachment = (attachment: AttachmentSummary): OpenBotQueueAttachment => ({
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    kind: attachment.kind === "image" ? "image" : "file",
  });

  const toQueueItem = (ctx: DeliveryContext, nowMs: number): OpenBotQueueItem => ({
    deliveryId: ctx.delivery.id,
    agentId: ctx.delivery.recipientAgentId,
    messageId: ctx.delivery.messageId,
    status: ctx.delivery.status as OpenBotQueueItem["status"],
    text: ctx.delivery.text,
    senderKind: ctx.delivery.sender.kind,
    channelId: ctx.channelId ?? null,
    taskId: ctx.taskId ?? null,
    turnId: ctx.delivery.turnId ?? null,
    createdAt: ctx.delivery.createdAt,
    editing: isEditing(ctx.delivery.id, nowMs),
    attachmentCount: ctx.delivery.attachments.length,
    attachments: ctx.delivery.attachments.map(toQueueAttachment),
  });

  const listQueue = (
    agentId: string,
    nowMs = clock.currentTimeMillisUnsafe(),
  ): OpenBotQueueSnapshot => {
    pruneExpiredHolds(nowMs);
    const deliveries = [...deps.mailbox.unfinished(), ...deps.mailbox.queued()]
      .filter((ctx) => ctx.delivery.recipientAgentId === agentId)
      .map((ctx) => toQueueItem(ctx, nowMs));
    return {
      agentId,
      activeTurnId: resolveActiveTurnId(agentId),
      deliveries,
    };
  };

  const updateStoredDelivery = Effect.fn("BotQueueControls.updateStoredDelivery")(
    function* (input: {
      readonly agentId: string;
      readonly deliveryId: string;
      readonly text: string;
      readonly keepAttachmentIds?: readonly string[] | undefined;
      readonly removeAttachmentIds?: readonly string[] | undefined;
      readonly attachmentDraftIds?: readonly string[] | undefined;
    }) {
      const ctx = deps.mailbox.getDelivery(input.deliveryId);
      if (!ctx || ctx.delivery.recipientAgentId !== input.agentId) {
        return yield* notFound(`Queued delivery ${input.deliveryId} was not found.`);
      }
      if (ctx.delivery.status !== "queued") {
        return yield* refused("Only queued messages can be edited.");
      }
      if (ctx.channelId || deps.isChannelDelivery(input.deliveryId)) {
        return yield* refused("Use channel task controls for channel deliveries.");
      }
      yield* Effect.try({
        try: () => {
          const row = deps.database.connection
            .prepare("SELECT delivery_json FROM t3_mailbox_deliveries WHERE delivery_id = ?")
            .get(input.deliveryId) as { delivery_json?: string } | undefined;
          if (!row?.delivery_json) {
            throw new Error(`Queued delivery ${input.deliveryId} missing from mailbox.`);
          }
          const parsed = decodeUnknownJson(row.delivery_json) as {
            context: {
              delivery: { text: string; attachments?: AttachmentSummary[] };
              managedAttachments?: Array<AttachmentSummary & { path: string }>;
            };
          };
          parsed.context.delivery.text = input.text;

          const hasAttachmentEdits =
            input.keepAttachmentIds !== undefined ||
            input.removeAttachmentIds !== undefined ||
            input.attachmentDraftIds !== undefined;
          if (hasAttachmentEdits) {
            const keepSet = input.keepAttachmentIds ? new Set(input.keepAttachmentIds) : null;
            const removeSet = input.removeAttachmentIds ? new Set(input.removeAttachmentIds) : null;
            const retain = (id: string) =>
              (keepSet === null || keepSet.has(id)) && (removeSet === null || !removeSet.has(id));

            const existingAttachments = parsed.context.delivery.attachments ?? [];
            const existingManaged = parsed.context.managedAttachments ?? [];
            const nextAttachments = existingAttachments.filter((att) => retain(att.id));
            const nextManaged = existingManaged.filter((att) => retain(att.id));
            const presentIds = new Set(nextAttachments.map((att) => att.id));

            if (input.attachmentDraftIds && input.attachmentDraftIds.length > 0) {
              const draftStmt = deps.database.connection.prepare(
                "SELECT path, summary_json FROM t3_channel_attachments WHERE attachment_id = ?",
              );
              for (const draftId of input.attachmentDraftIds) {
                if (presentIds.has(draftId)) continue;
                const draftRow = draftStmt.get(draftId) as
                  | { path?: string; summary_json?: string }
                  | undefined;
                if (!draftRow?.summary_json) continue;
                const summary = decodeUnknownJson(draftRow.summary_json) as AttachmentSummary;
                nextAttachments.push(summary);
                if (draftRow.path) {
                  nextManaged.push({ ...summary, path: draftRow.path });
                }
                presentIds.add(summary.id);
              }
            }

            parsed.context.delivery.attachments = nextAttachments;
            parsed.context.managedAttachments = nextManaged;
          }

          deps.database.connection
            .prepare("UPDATE t3_mailbox_deliveries SET delivery_json = ? WHERE delivery_id = ?")
            .run(encodeUnknownJson(parsed), input.deliveryId);
        },
        catch: (cause) => failed(`Could not update queued message: ${String(cause)}`),
      });
    },
  );

  const action = Effect.fn("BotQueueControls.action")(function* (
    input: OpenBotQueueAction,
    context?: { readonly sessionId?: string | null | undefined },
  ): Effect.fn.Return<OpenBotQueueResult, OpenBotChannelError> {
    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpiredHolds(nowMs);

    switch (input._tag) {
      case "list":
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };

      case "beginEdit": {
        const ctx = deps.mailbox.getDelivery(input.deliveryId);
        if (!ctx || ctx.delivery.recipientAgentId !== input.agentId) {
          return yield* notFound(`Queued delivery ${input.deliveryId} was not found.`);
        }
        if (ctx.delivery.status !== "queued") {
          return yield* refused("Only queued messages can be edited.");
        }
        if (ctx.channelId || deps.isChannelDelivery(input.deliveryId)) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        editHolds.set(input.deliveryId, {
          agentId: input.agentId,
          deliveryId: input.deliveryId,
          editId: input.editId,
          sessionId: context?.sessionId ?? null,
          expiresAt: nowMs + QUEUE_EDIT_HOLD_MS,
        });
        yield* scheduleHoldTimer(input.deliveryId, input.editId, input.agentId);
        deps.changed();
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "saveEdit": {
        const hold = editHolds.get(input.deliveryId);
        if (hold && hold.editId !== input.editId) {
          return yield* refused("Another edit session holds this queued message.");
        }
        yield* updateStoredDelivery({
          agentId: input.agentId,
          deliveryId: input.deliveryId,
          text: input.text,
          keepAttachmentIds: input.keepAttachmentIds,
          removeAttachmentIds: input.removeAttachmentIds,
          attachmentDraftIds: input.attachmentDraftIds,
        });
        yield* clearHold(input.deliveryId);
        deps.changed();
        deps.scheduleDrain(input.agentId);
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "cancelEdit": {
        const hold = editHolds.get(input.deliveryId);
        if (hold && (input.editId === undefined || hold.editId === input.editId)) {
          yield* clearHold(input.deliveryId);
          deps.changed();
          deps.scheduleDrain(input.agentId);
        }
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "update": {
        yield* updateStoredDelivery({
          agentId: input.agentId,
          deliveryId: input.deliveryId,
          text: input.text,
          keepAttachmentIds: input.keepAttachmentIds,
          removeAttachmentIds: input.removeAttachmentIds,
          attachmentDraftIds: input.attachmentDraftIds,
        });
        yield* clearHold(input.deliveryId);
        deps.changed();
        deps.scheduleDrain(input.agentId);
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "reorder": {
        if (input.deliveryIds.some((id) => deps.isChannelDelivery(id))) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        yield* deps.mailbox
          .reorderQueue(input.agentId, [...input.deliveryIds])
          .pipe(Effect.mapError((cause) => failed(`Could not reorder queue: ${String(cause)}`)));
        deps.changed();
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "cancel": {
        if (deps.isChannelDelivery(input.deliveryId)) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        yield* clearHold(input.deliveryId);
        yield* deps.mailbox
          .cancel(input.agentId, input.deliveryId)
          .pipe(Effect.mapError((error) => refused(String(error.cause ?? error))));
        deps.changed();
        deps.scheduleDrain(input.agentId);
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "steer": {
        const ctx = deps.mailbox.getDelivery(input.deliveryId);
        if (!ctx || ctx.delivery.recipientAgentId !== input.agentId) {
          return yield* notFound(`Queued delivery ${input.deliveryId} was not found.`);
        }
        if (ctx.channelId || deps.isChannelDelivery(input.deliveryId)) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        const quietRefusal = (refusalReason: OpenBotQueueSteerRefusalReason) => ({
          _tag: "steered" as const,
          outcome: "rejected" as const,
          quiet: true,
          refusalReason,
          snapshot: listQueue(input.agentId, nowMs),
        });
        if (ctx.delivery.status !== "queued") {
          return quietRefusal("queued-only");
        }
        const activeTurnId = resolveActiveTurnId(input.agentId);
        if (!activeTurnId) {
          return quietRefusal("not-running");
        }
        if (input.expectedTurnId !== undefined && input.expectedTurnId !== activeTurnId) {
          return quietRefusal("turn-changed");
        }
        if (
          ctx.delivery.sender.kind === "routine" ||
          deps.isRoutineRunningTurn?.(input.agentId, activeTurnId) === true
        ) {
          return quietRefusal("routine-run");
        }
        const outcome = yield* deps.steerRunningTurn({
          agentId: input.agentId,
          deliveryId: input.deliveryId,
          text: ctx.delivery.text,
          expectedTurnId: input.expectedTurnId ?? activeTurnId,
        });
        if (outcome === "accepted") {
          yield* clearHold(input.deliveryId);
          deps.mailbox.setStatus(input.deliveryId, "completed");
          deps.changed();
        }
        return {
          _tag: "steered" as const,
          outcome,
          quiet: false,
          refusalReason: outcome === "rejected" ? ("unsupported" as const) : null,
          snapshot: listQueue(input.agentId, nowMs),
        };
      }

      case "sendNow": {
        const ctx = deps.mailbox.getDelivery(input.deliveryId);
        if (!ctx || ctx.delivery.recipientAgentId !== input.agentId) {
          return yield* notFound(`Queued delivery ${input.deliveryId} was not found.`);
        }
        if (ctx.delivery.status !== "queued") {
          return yield* refused("Only queued messages can be sent now.");
        }
        if (ctx.channelId || deps.isChannelDelivery(input.deliveryId)) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        const queuedForAgent = deps.mailbox
          .queued()
          .filter(
            (item) =>
              item.delivery.recipientAgentId === input.agentId &&
              !item.channelId &&
              !deps.isChannelDelivery(item.delivery.id),
          );
        const head = queuedForAgent[0];
        if (head && head.delivery.id !== input.deliveryId && isEditing(head.delivery.id, nowMs)) {
          return yield* refused("Wait for the current queue edit to finish before sending now.");
        }
        yield* clearHold(input.deliveryId);
        const reorderedIds = [
          input.deliveryId,
          ...queuedForAgent.map((item) => item.delivery.id).filter((id) => id !== input.deliveryId),
        ];
        if (queuedForAgent[0]?.delivery.id !== input.deliveryId) {
          yield* deps.mailbox
            .reorderQueue(input.agentId, reorderedIds)
            .pipe(Effect.mapError((cause) => failed(`Could not reorder queue: ${String(cause)}`)));
        }
        const activeTurnId = resolveActiveTurnId(input.agentId);
        let interrupted = false;
        if (
          activeTurnId &&
          (input.expectedTurnId === undefined || input.expectedTurnId === activeTurnId) &&
          deps.interruptRunningTurn
        ) {
          interrupted = yield* deps
            .interruptRunningTurn({ agentId: input.agentId, turnId: activeTurnId })
            .pipe(Effect.orElseSucceed(() => false));
        }
        deps.changed();
        deps.scheduleDrain(input.agentId);
        return {
          _tag: "sentNow" as const,
          interrupted,
          snapshot: listQueue(input.agentId, nowMs),
        };
      }

      case "promoteToTask": {
        const ctx = deps.mailbox.getDelivery(input.deliveryId);
        if (!ctx || ctx.delivery.recipientAgentId !== input.agentId) {
          return yield* notFound(`Queued delivery ${input.deliveryId} was not found.`);
        }
        if (ctx.delivery.status !== "queued") {
          return yield* refused("Only queued messages can be promoted to an independent task.");
        }
        if (ctx.channelId || deps.isChannelDelivery(input.deliveryId)) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        yield* clearHold(input.deliveryId);
        yield* deps.mailbox
          .cancel(input.agentId, input.deliveryId)
          .pipe(Effect.mapError((error) => refused(String(error.cause ?? error))));
        if (deps.enforceAgentCapacity) {
          yield* deps.enforceAgentCapacity(input.agentId).pipe(Effect.ignore);
        }
        const attachmentDraftIds = [
          ...new Set([
            ...ctx.managedAttachments.map((item) => item.id),
            ...ctx.delivery.attachments.map((item) => item.id),
          ]),
        ];
        if (ctx.managedAttachments.length > 0) {
          const upsertAttachment = deps.database.connection.prepare(
            "INSERT OR IGNORE INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)",
          );
          for (const attachment of ctx.managedAttachments) {
            const { path: filePath, ...summary } = attachment;
            upsertAttachment.run(summary.id, filePath, encodeUnknownJson(summary));
          }
        }
        const title = input.title?.trim() || ctx.delivery.text.trim().slice(0, 72) || "Queued task";
        const created = yield* deps.agentTasks.action({
          _tag: "start",
          agentId: input.agentId,
          title,
          brief: ctx.delivery.text,
          origin: "user",
          ...(attachmentDraftIds.length > 0 ? { attachmentDraftIds } : {}),
        });
        if (created._tag !== "task") {
          return yield* failed("Could not create independent task for queued message.");
        }
        deps.changed();
        deps.scheduleDrain(input.agentId);
        return {
          _tag: "promoted" as const,
          taskId: created.task.id,
          threadId: created.task.threadId,
          snapshot: listQueue(input.agentId, nowMs),
        };
      }
    }
  });

  return {
    listQueue,
    isEditing,
    clearHoldsForSession,
    clearHoldsForAgent,
    action,
  };
});

export type BotQueueControls = Effect.Success<ReturnType<typeof makeBotQueueControls>>;
