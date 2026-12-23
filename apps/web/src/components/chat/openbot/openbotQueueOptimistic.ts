import type { OpenBotQueueItem, OpenBotQueueSnapshot } from "@t3tools/contracts";

const QUEUE_STATE_KEYS = [
  "status",
  "turnId",
  "text",
  "editing",
] as const satisfies readonly (keyof OpenBotQueueItem)[];

export interface OpenBotQueueEdit {
  readonly before: ReadonlyMap<string, OpenBotQueueItem>;
  readonly after: ReadonlyMap<string, OpenBotQueueItem>;
  readonly orderBefore?: readonly string[] | undefined;
  readonly orderAfter?: readonly string[] | undefined;
}

export type OpenBotQueueEditDirection = "apply" | "roll-back";

function sameQueueState(left: OpenBotQueueItem, right: OpenBotQueueItem): boolean {
  return QUEUE_STATE_KEYS.every((key) => left[key] === right[key]);
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function withQueueState(target: OpenBotQueueItem, source: OpenBotQueueItem): OpenBotQueueItem {
  return {
    ...target,
    status: source.status,
    turnId: source.turnId,
    text: source.text,
    editing: source.editing,
  };
}

function buildQueueEdit(
  snapshot: OpenBotQueueSnapshot,
  edited: readonly OpenBotQueueItem[],
): OpenBotQueueEdit | null {
  const before = new Map<string, OpenBotQueueItem>();
  const after = new Map<string, OpenBotQueueItem>();
  for (const delivery of edited) {
    const current = snapshot.deliveries.find((item) => item.deliveryId === delivery.deliveryId);
    if (current === undefined || sameQueueState(current, delivery)) continue;
    before.set(delivery.deliveryId, { ...current });
    after.set(delivery.deliveryId, delivery);
  }
  return after.size === 0 ? null : { before, after };
}

function queuedDmDelivery(
  snapshot: OpenBotQueueSnapshot | undefined,
  deliveryId: string,
): OpenBotQueueItem | undefined {
  return snapshot?.deliveries.find(
    (item) => item.deliveryId === deliveryId && item.status === "queued" && item.channelId === null,
  );
}

export function isChannelQueueItem(item: Pick<OpenBotQueueItem, "channelId">): boolean {
  return item.channelId !== null;
}

export function presentQueueDeliveries(
  deliveries: readonly OpenBotQueueItem[],
): OpenBotQueueItem[] {
  return deliveries.filter((item) => item.status === "queued" || item.status === "starting");
}

export function queuedDeliveriesInOrder(
  snapshot: OpenBotQueueSnapshot | undefined,
): OpenBotQueueItem[] {
  return (snapshot?.deliveries ?? []).filter((item) => item.status === "queued");
}

export function reorderableDmDeliveryIds(
  deliveries: readonly OpenBotQueueItem[],
  localEditingDeliveryId: string | null = null,
): string[] {
  return deliveries
    .filter(
      (item) =>
        item.channelId === null &&
        item.status === "queued" &&
        (!item.editing || item.deliveryId === localEditingDeliveryId),
    )
    .map((item) => item.deliveryId);
}

export function activeQueueTurnId(
  deliveries: readonly OpenBotQueueItem[],
  agentId: string,
  fallbackTurnId?: string | null,
): string | null {
  const running = deliveries.find(
    (item) => item.agentId === agentId && item.status === "running" && item.turnId !== null,
  );
  if (running?.turnId) return running.turnId;
  const starting = deliveries.find(
    (item) => item.agentId === agentId && item.status === "starting" && item.turnId !== null,
  );
  if (starting?.turnId) return starting.turnId;
  return fallbackTurnId ?? null;
}

export function cancelQueueEdit(
  snapshot: OpenBotQueueSnapshot | undefined,
  deliveryId: string,
): OpenBotQueueEdit | null {
  const delivery = queuedDmDelivery(snapshot, deliveryId);
  if (snapshot === undefined || delivery === undefined) return null;
  return buildQueueEdit(snapshot, [{ ...delivery, status: "cancelled", editing: false }]);
}

export function steerQueueEdit(
  snapshot: OpenBotQueueSnapshot | undefined,
  deliveryId: string,
  turnId: string,
): OpenBotQueueEdit | null {
  const delivery = queuedDmDelivery(snapshot, deliveryId);
  if (snapshot === undefined || delivery === undefined) return null;
  return buildQueueEdit(snapshot, [{ ...delivery, status: "starting", turnId }]);
}

export function editTextQueueEdit(
  snapshot: OpenBotQueueSnapshot | undefined,
  deliveryId: string,
  text: string,
): OpenBotQueueEdit | null {
  const delivery = queuedDmDelivery(snapshot, deliveryId);
  if (snapshot === undefined || delivery === undefined) return null;
  return buildQueueEdit(snapshot, [{ ...delivery, text, editing: false }]);
}

export function reorderQueueEdit(
  snapshot: OpenBotQueueSnapshot | undefined,
  deliveryIds: readonly string[],
): OpenBotQueueEdit | null {
  if (snapshot === undefined || deliveryIds.length === 0) return null;
  const dmQueued = snapshot.deliveries.filter(
    (item) => item.status === "queued" && item.channelId === null,
  );
  const byId = new Map(dmQueued.map((item) => [item.deliveryId, item]));
  const moved = deliveryIds.flatMap((id) => {
    const found = byId.get(id);
    return found ? [found] : [];
  });
  const requested = new Set(deliveryIds);
  if (moved.length !== deliveryIds.length || requested.size !== deliveryIds.length) return null;

  const orderBefore = snapshot.deliveries.map((item) => item.deliveryId);
  let next = 0;
  const orderAfter = snapshot.deliveries.map((item) =>
    requested.has(item.deliveryId)
      ? (moved[next++]?.deliveryId ?? item.deliveryId)
      : item.deliveryId,
  );
  if (sameOrder(orderBefore, orderAfter)) return null;
  return {
    before: new Map(),
    after: new Map(),
    orderBefore,
    orderAfter,
  };
}

function editSource(
  delivery: OpenBotQueueItem,
  edit: OpenBotQueueEdit,
  direction: OpenBotQueueEditDirection,
): OpenBotQueueItem | null {
  const before = edit.before.get(delivery.deliveryId);
  const after = edit.after.get(delivery.deliveryId);
  if (before === undefined || after === undefined) return null;
  if (direction === "apply") return sameQueueState(delivery, before) ? after : null;
  return sameQueueState(delivery, after) ? before : null;
}

export function queueWithEdit(
  snapshot: OpenBotQueueSnapshot,
  edit: OpenBotQueueEdit,
  direction: OpenBotQueueEditDirection,
): OpenBotQueueSnapshot {
  let changed = false;
  let deliveries: OpenBotQueueItem[] = snapshot.deliveries.map((delivery) => {
    const source = editSource(delivery, edit, direction);
    if (source === null) return delivery;
    changed = true;
    return withQueueState(delivery, source);
  });

  if (edit.orderBefore !== undefined && edit.orderAfter !== undefined) {
    const expectedOrder = direction === "apply" ? edit.orderBefore : edit.orderAfter;
    const targetOrder = direction === "apply" ? edit.orderAfter : edit.orderBefore;
    const currentOrder = deliveries.map((item) => item.deliveryId);
    if (sameOrder(currentOrder, expectedOrder)) {
      const byId = new Map(deliveries.map((item) => [item.deliveryId, item]));
      const reordered = targetOrder.flatMap((id) => {
        const item = byId.get(id);
        return item ? [item] : [];
      });
      if (reordered.length === deliveries.length) {
        deliveries = reordered;
        changed = true;
      }
    }
  }

  return changed ? { ...snapshot, deliveries } : snapshot;
}
