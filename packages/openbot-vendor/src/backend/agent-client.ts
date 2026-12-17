import type { AgentProviderId } from "@openbot/contracts/agent-providers";
import type { Effect } from "effect";

export type AgentProvider = AgentProviderId;

export interface AppliedCompaction {
  readonly externalThreadId: string;
  readonly contextTokens: number;
}

export interface AgentClient {
  readonly provider: AgentProvider;
  prepareCompaction?(
    externalThreadId: string,
    limitTokens: number,
  ): Effect.Effect<boolean | null, unknown>;
  discardPreparedCompaction?(externalThreadId: string): Effect.Effect<void>;
  applyPreparedCompaction?(
    externalThreadId: string,
    requested: boolean,
  ): Effect.Effect<AppliedCompaction | null, unknown>;
  holdsPreparedCompaction?(externalThreadId: string): boolean;
  samplePromptSuggestion?(
    externalThreadId: string,
    turnId: string,
    prompt: string,
  ): Effect.Effect<string | null, unknown>;
  request<T>(
    method: string,
    params: unknown,
    decoder: (value: unknown) => T,
    timeoutMs?: number,
  ): Effect.Effect<T, unknown>;
}
