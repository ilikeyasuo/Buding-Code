import {
  OpenBotChannelError,
  type OpenBotQueueAction,
  type OpenBotQueueItem,
  type OpenBotQueueResult,
  type OpenBotQueueSnapshot,
} from "@t3tools/contracts";
import type { DeliveryContext, MailboxStore, OpenBotDatabase } from "@t3tools/openbot-vendor";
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

  const isEditing = (deliveryId: string, nowMs = clock.currentTimeMillisUnsafe()): boolean => {
    pruneExpiredHolds(nowMs);
    return editHolds.has(deliveryId);
  };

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
  });

  const listQueue = (
    agentId: string,
    nowMs = clock.currentTimeMillisUnsafe(),
  ): OpenBotQueueSnapshot => {
    pruneExpiredHolds(nowMs);
    const deliveries = [...deps.mailbox.unfinished(), ...deps.mailbox.queued()]
      .filter((ctx) => ctx.delivery.recipientAgentId === agentId)
      .map((ctx) => toQueueItem(ctx, nowMs));
    return { agentId, deliveries };
  };

  const updateStoredDeliveryText = Effect.fn("BotQueueControls.updateStoredDeliveryText")(
    function* (agentId: string, deliveryId: string, nextText: string) {
      const ctx = deps.mailbox.getDelivery(deliveryId);
      if (!ctx || ctx.delivery.recipientAgentId !== agentId) {
        return yield* notFound(`Queued delivery ${deliveryId} was not found.`);
      }
      if (ctx.delivery.status !== "queued") {
        return yield* refused("Only queued messages can be edited.");
      }
      if (ctx.channelId || deps.isChannelDelivery(deliveryId)) {
        return yield* refused("Use channel task controls for channel deliveries.");
      }
      yield* Effect.try({
        try: () => {
          const row = deps.database.connection
            .prepare("SELECT delivery_json FROM t3_mailbox_deliveries WHERE delivery_id = ?")
            .get(deliveryId) as { delivery_json?: string } | undefined;
          if (!row?.delivery_json) {
            throw new Error(`Queued delivery ${deliveryId} missing from mailbox.`);
          }
          const parsed = decodeUnknownJson(row.delivery_json) as {
            context: { delivery: { text: string } };
          };
          parsed.context.delivery.text = nextText;
          deps.database.connection
            .prepare("UPDATE t3_mailbox_deliveries SET delivery_json = ? WHERE delivery_id = ?")
            .run(encodeUnknownJson(parsed), deliveryId);
        },
        catch: (cause) => failed(`Could not update queued message: ${String(cause)}`),
      });
    },
  );

  const action = Effect.fn("BotQueueControls.action")(function* (
    input: OpenBotQueueAction,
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
        yield* updateStoredDeliveryText(input.agentId, input.deliveryId, input.text);
        yield* clearHold(input.deliveryId);
        deps.changed();
        deps.scheduleDrain(input.agentId);
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "cancelEdit": {
        const hold = editHolds.get(input.deliveryId);
        if (hold && hold.editId === input.editId) {
          yield* clearHold(input.deliveryId);
          deps.changed();
          deps.scheduleDrain(input.agentId);
        }
        return { _tag: "snapshot" as const, snapshot: listQueue(input.agentId, nowMs) };
      }

      case "update": {
        yield* updateStoredDeliveryText(input.agentId, input.deliveryId, input.text);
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
        if (ctx.delivery.status !== "queued") {
          return yield* refused("Only queued messages can be steered into an active turn.");
        }
        if (ctx.channelId || deps.isChannelDelivery(input.deliveryId)) {
          return yield* refused("Use channel task controls for channel deliveries.");
        }
        const outcome = yield* deps.steerRunningTurn({
          agentId: input.agentId,
          deliveryId: input.deliveryId,
          text: ctx.delivery.text,
          ...(input.expectedTurnId !== undefined ? { expectedTurnId: input.expectedTurnId } : {}),
        });
        if (outcome === "accepted") {
          yield* clearHold(input.deliveryId);
          deps.mailbox.setStatus(input.deliveryId, "completed");
          deps.changed();
        }
        return {
          _tag: "steered" as const,
          outcome,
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
    action,
  };
});

export type BotQueueControls = Effect.Success<ReturnType<typeof makeBotQueueControls>>;
