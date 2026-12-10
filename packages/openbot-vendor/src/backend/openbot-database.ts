// T3 shim for OpenBot's `OpenBotDatabase`: the channel layer keeps its own tables through the
// vendored `DatabaseCore`, while conversations live in T3 threads and are read through `T3Threads`.
import type { DatabaseSync } from "node:sqlite";
import type { AgentProviderId } from "@openbot/contracts/agent-providers";
import type { ConversationSnapshot } from "@openbot/contracts/ipc";
import { DatabaseCore, type DatabaseCoreOptions, type OrchestrationEventInput } from "./database/database-core";

export interface ProviderSession {
  id: string;
  threadId: string;
  provider: AgentProviderId;
  externalSessionId: string;
  model: string;
  effort: string;
  state: "active" | "inactive" | "failed";
  createdAt: string;
  updatedAt: string;
  resumeCursor: string | null;
}

/** How the channel layer reads the conversations of execution threads, which T3 owns. */
export interface T3Threads {
  readConversation(agentId: string, threadId: string | null): ConversationSnapshot;
  readTurnConversation(agentId: string, threadId: string, turnId: string): ConversationSnapshot;
  readLatestTurnId(turnIds: string[]): string | null;
  activeProviderSession(threadId: string, provider: AgentProviderId): ProviderSession | null;
}

const emptyConversation = (agentId: string, threadId: string | null): ConversationSnapshot => ({
  agentId,
  threadId,
  activeTurnId: null,
  revision: 0,
  messages: [],
});

const NO_THREADS: T3Threads = {
  readConversation: emptyConversation,
  readTurnConversation: (agentId, threadId) => emptyConversation(agentId, threadId),
  readLatestTurnId: () => null,
  activeProviderSession: () => null,
};

export class OpenBotDatabase {
  readonly #core: DatabaseCore;
  threads: T3Threads = NO_THREADS;

  constructor(
    readonly userDataPath: string,
    checkIntegrity?: DatabaseCoreOptions["checkIntegrity"],
  ) {
    this.#core = new DatabaseCore({ userDataPath, checkIntegrity });
  }

  get path(): string {
    return this.#core.path;
  }

  initialize() {
    return this.#core.initialize();
  }

  close(): void {
    this.#core.close();
  }

  get connection(): DatabaseSync {
    return this.#core.connection;
  }

  dispatch<T>(
    commandId: string,
    events: OrchestrationEventInput[],
    project: (db: DatabaseSync, sequences: number[]) => T,
  ): T {
    return this.#core.dispatch(commandId, events, project);
  }

  commandResult(commandId: string): unknown | undefined {
    return this.#core.commandResult(commandId);
  }

  readConversation(agentId: string, threadId: string | null): ConversationSnapshot {
    return this.threads.readConversation(agentId, threadId);
  }

  readTurnConversation(agentId: string, threadId: string, turnId: string): ConversationSnapshot {
    return this.threads.readTurnConversation(agentId, threadId, turnId);
  }

  readLatestTurnId(turnIds: string[]): string | null {
    return this.threads.readLatestTurnId(turnIds);
  }

  activeProviderSession(threadId: string, provider: AgentProviderId): ProviderSession | null {
    return this.threads.activeProviderSession(threadId, provider);
  }
}
