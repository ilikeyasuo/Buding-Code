import * as Schema from "effect/Schema";

import { AuthGrantScopes, AuthModelPolicy } from "./auth.ts";
import {
  AuthSessionId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PortSchema,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const SandboxImportedMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(200_000)),
  createdAt: IsoDateTime,
});
export type SandboxImportedMessage = typeof SandboxImportedMessage.Type;

export const SandboxId = TrimmedNonEmptyString.pipe(Schema.brand("SandboxId"));
export type SandboxId = typeof SandboxId.Type;

export const SandboxStatus = Schema.Literals([
  "running",
  "stopped",
  "starting",
  "error",
  "missing",
]);
export type SandboxStatus = typeof SandboxStatus.Type;

export const SandboxAuthSyncStatus = Schema.Literals([
  "synced",
  "pending",
  "host-signed-out",
  "error",
]);
export type SandboxAuthSyncStatus = typeof SandboxAuthSyncStatus.Type;

const isHttpsUrl = Schema.makeFilter(
  (value: string) => {
    try {
      // React Native's URL has no `canParse`.
      const parsed = new URL(value);
      return parsed.protocol === "https:" && parsed.host !== "";
    } catch {
      return false;
    }
  },
  {
    expected: "an https:// URL",
  },
);

export const SandboxHttpsUrl = TrimmedNonEmptyString.check(isHttpsUrl);
export type SandboxHttpsUrl = typeof SandboxHttpsUrl.Type;

export const SandboxDockerHealth = Schema.Struct({
  available: Schema.Boolean,
  detail: Schema.NullOr(TrimmedNonEmptyString),
  checkedAt: IsoDateTime,
});
export type SandboxDockerHealth = typeof SandboxDockerHealth.Type;

export const SandboxRecord = Schema.Struct({
  id: SandboxId,
  name: TrimmedNonEmptyString,
  containerName: TrimmedNonEmptyString,
  loopbackPort: PortSchema,
  tunnelUrl: Schema.NullOr(TrimmedNonEmptyString),
  customHttpsUrl: Schema.NullOr(SandboxHttpsUrl),
  status: SandboxStatus,
  authSyncStatus: SandboxAuthSyncStatus,
  authSyncedAt: Schema.NullOr(IsoDateTime),
  cliVersion: Schema.NullOr(TrimmedNonEmptyString),
  cliSyncedAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SandboxRecord = typeof SandboxRecord.Type;

export const SandboxShareLinkSummary = Schema.Struct({
  pairingLinkId: TrimmedNonEmptyString,
  pairingUrl: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  expiresAt: Schema.DateTimeUtc,
  maxSessionExpiresAt: Schema.NullOr(Schema.DateTimeUtc),
  modelPolicy: AuthModelPolicy,
});
export type SandboxShareLinkSummary = typeof SandboxShareLinkSummary.Type;

export const SandboxSummary = Schema.Struct({
  ...SandboxRecord.fields,
  publicUrl: Schema.NullOr(TrimmedNonEmptyString),
  diskUsageBytes: Schema.NullOr(NonNegativeInt),
  activeCollaboratorSessions: NonNegativeInt,
  activeShareLinks: Schema.optionalKey(Schema.Array(SandboxShareLinkSummary)),
});
export type SandboxSummary = typeof SandboxSummary.Type;

export const SandboxIdInput = Schema.Struct({
  sandboxId: SandboxId,
  relayAccessToken: Schema.optionalKey(TrimmedNonEmptyString),
});
export type SandboxIdInput = typeof SandboxIdInput.Type;

export const SandboxCreateInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  relayAccessToken: Schema.optionalKey(TrimmedNonEmptyString),
});
export type SandboxCreateInput = typeof SandboxCreateInput.Type;

export const SandboxRenameInput = Schema.Struct({
  sandboxId: SandboxId,
  name: TrimmedNonEmptyString,
});
export type SandboxRenameInput = typeof SandboxRenameInput.Type;

export const SandboxDeleteResult = Schema.Struct({
  sandboxId: SandboxId,
  deleted: Schema.Boolean,
});
export type SandboxDeleteResult = typeof SandboxDeleteResult.Type;

export const SandboxCollaboratorGrantInput = Schema.Struct({
  sandboxId: SandboxId,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  modelPolicy: AuthModelPolicy,
  /** Positive hours, `null` for never expiring, or omitted for the default 24h window. */
  expiresInHours: Schema.optionalKey(Schema.NullOr(PositiveInt)),
  maxSessionExpiresAt: Schema.optionalKey(Schema.NullOr(Schema.DateTimeUtc)),
  includeTerminal: Schema.optionalKey(Schema.Boolean),
  /** Optional host thread whose conversation history is copied into the shared space. */
  sourceThreadId: Schema.optionalKey(ThreadId),
});
export type SandboxCollaboratorGrantInput = typeof SandboxCollaboratorGrantInput.Type;

export const SandboxCollaboratorGrantResult = Schema.Struct({
  sandboxId: SandboxId,
  pairingLinkId: TrimmedNonEmptyString,
  credential: TrimmedNonEmptyString,
  pairingUrl: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  expiresAt: Schema.DateTimeUtc,
  maxSessionExpiresAt: Schema.NullOr(Schema.DateTimeUtc),
  scopes: AuthGrantScopes,
  modelPolicy: AuthModelPolicy,
  importedThreadId: Schema.optionalKey(ThreadId),
});
export type SandboxCollaboratorGrantResult = typeof SandboxCollaboratorGrantResult.Type;

export const SandboxImportConversationInput = Schema.Struct({
  sourceEnvironmentId: EnvironmentId,
  sourceThreadId: ThreadId,
  handoffId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  modelSelection: ModelSelection,
  messages: Schema.Array(SandboxImportedMessage),
});
export type SandboxImportConversationInput = typeof SandboxImportConversationInput.Type;

export const SandboxImportConversationResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
});
export type SandboxImportConversationResult = typeof SandboxImportConversationResult.Type;

export const SandboxSessionPolicyUpdateInput = Schema.Struct({
  sandboxId: SandboxId,
  sessionId: AuthSessionId,
  modelPolicy: Schema.NullOr(AuthModelPolicy),
});
export type SandboxSessionPolicyUpdateInput = typeof SandboxSessionPolicyUpdateInput.Type;

export const SandboxRevokeSessionInput = Schema.Struct({
  sandboxId: SandboxId,
  sessionId: AuthSessionId,
});
export type SandboxRevokeSessionInput = typeof SandboxRevokeSessionInput.Type;

export const SandboxRevokeSessionResult = Schema.Struct({
  sandboxId: SandboxId,
  sessionId: AuthSessionId,
  revoked: Schema.Boolean,
});
export type SandboxRevokeSessionResult = typeof SandboxRevokeSessionResult.Type;

export const SandboxRevokeShareLinkInput = Schema.Struct({
  sandboxId: SandboxId,
  pairingLinkId: TrimmedNonEmptyString,
});
export type SandboxRevokeShareLinkInput = typeof SandboxRevokeShareLinkInput.Type;

export const SandboxRevokeShareLinkResult = Schema.Struct({
  sandboxId: SandboxId,
  pairingLinkId: TrimmedNonEmptyString,
  revoked: Schema.Boolean,
});
export type SandboxRevokeShareLinkResult = typeof SandboxRevokeShareLinkResult.Type;

export const SandboxErrorReason = Schema.Literals([
  "docker_unavailable",
  "image_build_failed",
  "not_found",
  "port_allocation_failed",
  "container_operation_failed",
  "tunnel_failed",
  "admin_bridge_failed",
  "host_signed_out",
  "cli_cache_failed",
  "invalid_input",
  "storage_failed",
]);
export type SandboxErrorReason = typeof SandboxErrorReason.Type;

export class SandboxError extends Schema.TaggedError<SandboxError>()("SandboxError", {
  reason: SandboxErrorReason,
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Sandbox error (${this.reason}): ${this.detail}`;
  }
}
