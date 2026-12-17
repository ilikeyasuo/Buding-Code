// T3 cut shim: type boundary for vendored openbot-mcp-actions.ts.
import type { HostReleaseStatus } from "@openbot/contracts/ipc";
import type { Effect } from "effect";

export interface HostReleaseService {
  snapshot(): HostReleaseStatus;
  check(): Effect.Effect<HostReleaseStatus>;
}
