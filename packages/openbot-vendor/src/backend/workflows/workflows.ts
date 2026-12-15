import type { WorkflowRun } from "@openbot/contracts/ipc";
import type { ReceivedWebhookEvent } from "../routine-store";

export interface WorkflowWebhookDelivery {
  workflowId: string;
  nodeId: string;
  event: ReceivedWebhookEvent;
}

export type WorkflowWebhookResult =
  | { kind: "started"; run: WorkflowRun }
  | { kind: "ignored"; reason: "busy" | "refused" }
  | { kind: "duplicate" }
  | { kind: "gone" }
  | { kind: "too-large" }
  | { kind: "bad-answer" };
