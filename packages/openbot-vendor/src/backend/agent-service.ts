import { createHash } from "node:crypto";
import type { Effect } from "effect";
import type {
  AgentEvent,
  AgentMemory,
  AgentModelChoice,
  AgentModelOption,
  AgentSummary,
  AgentTask,
  AgentTaskInput,
  AvatarImageInput,
  ChannelRoutine,
  ChannelRoutineRun,
  ConversationMessageSender,
  ConversationSearchPage,
  CreateAgentMemoryInput,
  CreateRoutineInput,
  DeleteAgentMemoryInput,
  ListRoutineRunsInput,
  McpServerConfig,
  QueueDelivery,
  QueuedMessageReceipt,
  Routine,
  RoutineRun,
  SaveMcpServerInput,
  SendMessageInput,
  SharedTable,
  StartAgentTaskInput,
  TestRoutineInput,
  UpdateAgentInput,
  UpdateAgentMemoryInput,
  UpdateRoutineInput,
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

export interface AgentService extends RoutineCalendarHost {
  channels: Pick<ChannelService, "store" | "command">;
  listAgents(): AgentSummary[];
  listQueue(agentId: string): { deliveries: QueueDelivery[] };
  agentModels(choice: Pick<AgentModelChoice, "provider" | "providerAccountId">): AgentModelOption[];
  createAgentProfile(input: {
    name: string;
    title?: string;
    description: string;
    avatarSeed: string;
    avatarHue: null;
    workspaceOnly?: boolean;
  }): Effect.Effect<AgentSummary, AgentLifecycleFailed>;
  updateAgent(
    input: UpdateAgentInput,
    initiatingAgentId?: string,
    queueWhileBusy?: boolean,
  ): Effect.Effect<AgentSummary, AgentLifecycleFailed>;
  setAvatar(
    agentId: string,
    image: AvatarImageInput | null,
  ): Effect.Effect<AgentSummary, AgentLifecycleFailed>;
  deleteAgent(agentId: string): Effect.Effect<void, AgentLifecycleFailed>;
  deleteChannel(channelId: string): Effect.Effect<void, AgentLifecycleFailed>;
  saveMcpServer(input: SaveMcpServerInput): Effect.Effect<McpServerConfig, AgentLifecycleFailed>;
  removeMcpServer(input: { mcpServerId: string }): Effect.Effect<void, AgentLifecycleFailed>;
  listMemories(agentId: string): AgentMemory[];
  createMemory(input: CreateAgentMemoryInput): AgentMemory;
  updateMemory(input: UpdateAgentMemoryInput): AgentMemory;
  deleteMemory(input: DeleteAgentMemoryInput): void;
  listTables(): Effect.Effect<SharedTable[], AgentLifecycleFailed>;
  createRoutine(input: CreateRoutineInput): Routine;
  updateRoutine(input: UpdateRoutineInput): Routine;
  testRoutine(input: TestRoutineInput): Effect.Effect<RoutineRun, AgentLifecycleFailed>;
  stopRoutineRun(input: {
    agentId: string;
    routineId: string;
    runId: string;
  }): Effect.Effect<void, AgentLifecycleFailed>;
  listRoutineRuns(input: ListRoutineRunsInput, withSkipped?: boolean): RoutineRun[];
  searchConversationMessages(
    query: string,
    agentId?: string,
    cursor?: string,
    limit?: number,
    includeSideThreads?: boolean,
    excludedAgentIds?: ReadonlySet<string>,
  ): Effect.Effect<ConversationSearchPage, AgentLifecycleFailed>;
  sendMessage(
    input: SendMessageInput,
    sender?: ConversationMessageSender,
    timezone?: string,
    fromChrome?: boolean,
    privileged?: boolean,
  ): Effect.Effect<QueuedMessageReceipt, AgentLifecycleFailed>;
  startTask(
    input: StartAgentTaskInput,
    sender?: ConversationMessageSender,
    timezone?: string,
    privileged?: boolean,
  ): Effect.Effect<AgentTask, AgentLifecycleFailed>;
  stopTask(input: AgentTaskInput): Effect.Effect<void, AgentLifecycleFailed>;
  closeTask(input: AgentTaskInput): Effect.Effect<void, AgentLifecycleFailed>;
  reopenTask(input: AgentTaskInput): void;
  taskWaitsForPerson(agentId: string, taskId: string, memberId?: string): boolean;
  on(event: "event", listener: (event: AgentEvent) => void): this;
  off(event: "event", listener: (event: AgentEvent) => void): this;
}

export interface RoutineCalendarHost {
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
