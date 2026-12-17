// T3 cut shim: type boundary for vendored openbot-mcp-actions.ts.
import type { LibraryFolderAction, LibraryFoldersSnapshot } from "@openbot/contracts/ipc";
import type { Effect } from "effect";
import type { CrmHandle } from "../../backend/crm/crm";
import type { WorkflowsHandle } from "../../backend/workflows/workflows";

export type TeamApiCrm = Pick<CrmHandle, "customers" | "customersByIds" | "settings" | "apply">;

export interface TeamApiLibraryFolders {
  snapshot(): LibraryFoldersSnapshot;
  change(
    action: LibraryFolderAction,
    guard?: (impact: { agentIds: ReadonlySet<string> }) => void,
  ): Effect.Effect<LibraryFoldersSnapshot, unknown>;
}

export type TeamApiWorkflows = Pick<
  WorkflowsHandle,
  "startRun" | "run" | "runs" | "workflowOf" | "stopRun" | "setPaused"
>;
