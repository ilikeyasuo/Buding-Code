import { createHash } from "node:crypto";
import type {
  ConversationMessageSender,
  ChannelRoutine,
  ChannelRoutineRun,
  Routine,
  RoutineRun,
} from "@openbot/contracts/ipc";
import type { ChannelService } from "./channel-service";
export type AgentLifecycleFailed = { readonly cause: unknown };

export function userSendKey(
  sender: ConversationMessageSender | undefined,
  agentId: string,
  clientMessageId: string,
): string {
  return `user-send:${createHash("sha256")
    .update(JSON.stringify([sender?.id ?? null, agentId, clientMessageId]))
    .digest("hex")}`;
}

export interface AgentService {
  channels: Pick<ChannelService, "store">;
  listAgents(): { id: string; name: string }[];
  listRoutines(agentId: string): Routine[];
  listRoutineRuns(input: { agentId: string; routineId: string; limit: number }): RoutineRun[];
  listChannelRoutines(channelId: string): ChannelRoutine[];
  listChannelRoutineRuns(input: {
    channelId: string;
    routineId: string;
    limit: number;
  }): ChannelRoutineRun[];
}
