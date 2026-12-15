import type { ChannelRoutineRun } from "@openbot/contracts/ipc";
import type { Effect } from "effect";
import type { ReceivedWebhookEvent, RoutineStore, WebhookReceiveResult } from "./routine-store";

type Ref = { channelId: string; routineId: string };
type Action<T> = Effect.Effect<T, { readonly cause: unknown }>;

export interface ChannelRoutineScheduler extends Pick<RoutineStore, "listRecords" | "getRecord" | "saveRecord"> {
  listRuns(input: Ref & { limit: number }, withSkipped: boolean): ChannelRoutineRun[];
  delete(input: Ref, access: { webhook: true }): void;
  test(input: Ref, access: { webhook: true }): Action<unknown>;
  receiveWebhook(channelId: string, routineId: string, event: ReceivedWebhookEvent): Action<WebhookReceiveResult<ChannelRoutineRun> | { kind: "unavailable" }>;
}
