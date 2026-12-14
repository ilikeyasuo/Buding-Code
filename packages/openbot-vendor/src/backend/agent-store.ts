import type { OpenBotDatabase } from "./openbot-database";

export interface AgentStore {
  readonly database: OpenBotDatabase;
}
