// T3 cut shim: type boundary for vendored openbot-mcp-actions.ts.
import type { HostUpdateStatus } from "@openbot/contracts/ipc";
import type { Effect } from "effect";

export interface RequestedUpdateMember {
  id: string;
  name: string;
}

export interface RequestedUpdate {
  snapshot(): HostUpdateStatus;
  requestWhenIdle(member: RequestedUpdateMember): Effect.Effect<HostUpdateStatus, unknown>;
  cancel(): HostUpdateStatus;
}
