// T3 cut shim: type boundary for vendored openbot-mcp-actions.ts.
import type { TeamMemberSummary, UpdateTeamMemberInput } from "@openbot/contracts/ipc";
import type { Effect } from "effect";

export interface HostService {
  listMembers(): Effect.Effect<TeamMemberSummary[], unknown>;
  updateMember(
    input: UpdateTeamMemberInput,
    actor?: { id: string; name: string },
  ): Effect.Effect<TeamMemberSummary, unknown>;
}
