export interface ConversationRuntime {
  requireKnownAgent(agentId: string): { id: string };
  unloadAgentThreads(agentId: string): void;
  publicThreadId(agentId: string, threadId: string): string;
}
