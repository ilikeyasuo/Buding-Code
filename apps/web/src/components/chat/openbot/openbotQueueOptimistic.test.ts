import type { OpenBotQueueItem, OpenBotQueueSnapshot } from "@t3tools/contracts/openbotRuntime";
import { describe, expect, it } from "vite-plus/test";

import {
  activeQueueTurnId,
  cancelQueueEdit,
  editTextQueueEdit,
  queueWithEdit,
  reorderQueueEdit,
  reorderableDmDeliveryIds,
  steerQueueEdit,
} from "./openbotQueueOptimistic";
import { isQuietSteerRefusal } from "./quietSteerRefusal";

const makeItem = (overrides: Partial<OpenBotQueueItem> = {}): OpenBotQueueItem => ({
  deliveryId: "d-1",
  agentId: "dana",
  messageId: "m-1",
  status: "queued",
  text: "Check logs",
  senderKind: "user",
  channelId: null,
  taskId: null,
  turnId: null,
  createdAt: "2026-12-10T09:00:00.000Z",
  editing: false,
  attachmentCount: 0,
  ...overrides,
});

const makeSnapshot = (deliveries: readonly OpenBotQueueItem[]): OpenBotQueueSnapshot => ({
  agentId: "dana",
  deliveries: [...deliveries],
});

describe("openbotQueueOptimistic", () => {
  it("applies and rolls back cancel edits while ignoring channel deliveries", () => {
    const dm = makeItem({ deliveryId: "d-dm" });
    const chan = makeItem({ deliveryId: "d-ch", channelId: "launch", taskId: "task-1" });
    const snapshot = makeSnapshot([dm, chan]);

    expect(cancelQueueEdit(snapshot, "d-ch")).toBeNull();

    const edit = cancelQueueEdit(snapshot, "d-dm");
    expect(edit).not.toBeNull();
    const applied = queueWithEdit(snapshot, edit!, "apply");
    expect(applied.deliveries.find((d) => d.deliveryId === "d-dm")?.status).toBe("cancelled");

    const rolledBack = queueWithEdit(applied, edit!, "roll-back");
    expect(rolledBack.deliveries.find((d) => d.deliveryId === "d-dm")?.status).toBe("queued");
  });

  it("applies and rolls back steer edits with the active turn id", () => {
    const running = makeItem({ deliveryId: "d-run", status: "running", turnId: "turn-42" });
    const queued = makeItem({ deliveryId: "d-q", status: "queued", turnId: null });
    const snapshot = makeSnapshot([running, queued]);

    expect(activeQueueTurnId(snapshot.deliveries, "dana", "fallback")).toBe("turn-42");

    const edit = steerQueueEdit(snapshot, "d-q", "turn-42");
    expect(edit).not.toBeNull();
    const applied = queueWithEdit(snapshot, edit!, "apply");
    expect(applied.deliveries[1]).toMatchObject({ status: "starting", turnId: "turn-42" });

    const rolledBack = queueWithEdit(applied, edit!, "roll-back");
    expect(rolledBack.deliveries[1]).toMatchObject({ status: "queued", turnId: null });
  });

  it("reorders only DM queued items and preserves channel deliveries on apply and rollback", () => {
    const dm1 = makeItem({ deliveryId: "d-1" });
    const chan = makeItem({ deliveryId: "d-ch", channelId: "launch", taskId: "task-1" });
    const dm2 = makeItem({ deliveryId: "d-2" });
    const snapshot = makeSnapshot([dm1, chan, dm2]);

    expect(reorderableDmDeliveryIds(snapshot.deliveries)).toEqual(["d-1", "d-2"]);
    expect(reorderQueueEdit(snapshot, ["d-ch", "d-1"])).toBeNull();

    const edit = reorderQueueEdit(snapshot, ["d-2", "d-1"]);
    expect(edit).not.toBeNull();
    const applied = queueWithEdit(snapshot, edit!, "apply");
    expect(applied.deliveries.map((d) => d.deliveryId)).toEqual(["d-2", "d-ch", "d-1"]);

    const rolledBack = queueWithEdit(applied, edit!, "roll-back");
    expect(rolledBack.deliveries.map((d) => d.deliveryId)).toEqual(["d-1", "d-ch", "d-2"]);
  });

  it("skips rollback when concurrent state changed", () => {
    const dm = makeItem({ deliveryId: "d-1", text: "first" });
    const snapshot = makeSnapshot([dm]);
    const edit = editTextQueueEdit(snapshot, "d-1", "second");
    expect(edit).not.toBeNull();

    const mutatedConcurrently = makeSnapshot([makeItem({ deliveryId: "d-1", text: "server-v3" })]);
    expect(queueWithEdit(mutatedConcurrently, edit!, "roll-back")).toBe(mutatedConcurrently);
  });
});

describe("isQuietSteerRefusal", () => {
  it("suppresses expected steer race refusals and keeps real errors", () => {
    expect(isQuietSteerRefusal(new Error("Only queued messages can be steered."))).toBe(true);
    expect(
      isQuietSteerRefusal({
        reason: "refused",
        message: "Only queued messages can be steered into an active turn.",
      }),
    ).toBe(true);
    expect(
      isQuietSteerRefusal("The active turn changed before this message could be steered."),
    ).toBe(true);
    expect(
      isQuietSteerRefusal(
        "A routine is running now. Your message stays in the queue and starts after the routine.",
      ),
    ).toBe(true);
    expect(isQuietSteerRefusal(new Error("WebSocket disconnected"))).toBe(false);
    expect(isQuietSteerRefusal(null)).toBe(false);
  });
});
