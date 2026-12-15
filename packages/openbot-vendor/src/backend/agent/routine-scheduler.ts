import type { RoutineRun } from "@openbot/contracts/ipc";
import { type Effect, Schema } from "effect";
import type { ReceivedWebhookEvent, RoutineStore, WebhookReceiveResult } from "../routine-store";

export class RoutineOperationFailed extends Schema.TaggedError<RoutineOperationFailed>()("RoutineOperationFailed", {
  cause: Schema.Defect(),
}) {}

type Ref = { agentId: string; routineId: string };
type Action<T> = Effect.Effect<T, { readonly cause: unknown }>;

export interface RoutineScheduler extends Pick<RoutineStore, "listRecords" | "getRecord" | "saveRecord"> {
  listRuns(input: Ref & { limit: number }, withSkipped: boolean): RoutineRun[];
  stateChanged(agentId: string): void;
  delete(input: Ref, access: { webhook: true }): Action<void>;
  test(input: Ref, access: { webhook: true }): Action<unknown>;
  receiveWebhook(agentId: string, routineId: string, event: ReceivedWebhookEvent): Action<WebhookReceiveResult<RoutineRun> | { kind: "unavailable" }>;
}
