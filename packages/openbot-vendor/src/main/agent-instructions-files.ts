// T3 cut shim: type boundary for vendored openbot-mcp-actions.ts and automation-server.ts.
import type { AgentInstructionsFile, SaveAgentInstructionsInput } from "@openbot/contracts/ipc";

export class AgentInstructionsRefusedError extends Error {}

export interface AgentInstructionsFiles {
  listAgents(): readonly { id: string }[];
  read(agentId: string): Promise<AgentInstructionsFile>;
  save(input: SaveAgentInstructionsInput): Promise<AgentInstructionsFile>;
  revealPath(agentId: string): Promise<string>;
}
