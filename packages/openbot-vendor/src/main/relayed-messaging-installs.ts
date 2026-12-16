import type { Effect } from "effect";
import type { RemoteWorkflowError } from "./remote-service-effects";

export type RelayedPlatform = "slack" | "discord";

export type ResponseDecoder<T> = (value: unknown) => T;

export interface RemoteRequestInit {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface RelayedInstallsRemote {
  request<T>(
    serverId: string,
    path: string,
    decoder: ResponseDecoder<T>,
    init?: RemoteRequestInit,
  ): Effect.Effect<T, RemoteWorkflowError>;
}
