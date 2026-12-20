import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OPENBOT_ADMIN_POLICY_LIMITS = {
  sharedPersonality: 16_000,
  sharedInstructions: 32_000,
  timezone: 128,
  maxTurnsPerRun: 128,
  maxAgents: 200,
  notificationExceptions: 1_000,
  auditEntries: 1_000,
  auditText: 1_000,
} as const;

const OPENBOT_NOTIFICATION_MODES = ["all", "mentions", "muted"] as const;
export const OpenBotNotificationMode = Schema.Literals(OPENBOT_NOTIFICATION_MODES);
export type OpenBotNotificationMode = typeof OpenBotNotificationMode.Type;

export const OpenBotNotificationRule = Schema.Struct({
  mode: OpenBotNotificationMode,
  sound: Schema.Boolean,
});
export type OpenBotNotificationRule = typeof OpenBotNotificationRule.Type;

export const OpenBotAgentPolicyOverrides = Schema.Struct({
  allowComputerUse: Schema.optionalKey(Schema.Boolean),
  allowNewChat: Schema.optionalKey(Schema.Boolean),
  allowExternalMessaging: Schema.optionalKey(Schema.Boolean),
  browserProfileId: Schema.optionalKey(Schema.NullOr(Id)),
  voiceId: Schema.optionalKey(Schema.NullOr(Id)),
  accentColor: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))),
});
export type OpenBotAgentPolicyOverrides = typeof OpenBotAgentPolicyOverrides.Type;

export const OpenBotHostAdminPolicies = Schema.Struct({
  sharedPersonality: Schema.String.check(
    Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.sharedPersonality),
  ),
  sharedInstructions: Schema.String.check(
    Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.sharedInstructions),
  ),
  timezone: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.timezone)),
  ),
  maxTurnsPerRun: Schema.NullOr(Schema.Int),
  maxAgents: Schema.NullOr(Schema.Int),
  browsingMemoryEnabled: Schema.Boolean,
  showAcpNotes: Schema.optionalKey(Schema.Boolean),
  defaultLocale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
  notificationDefaults: OpenBotNotificationRule,
  notificationExceptions: Schema.Record(Schema.String, OpenBotNotificationRule),
  agentAccessMatrix: Schema.Record(Schema.String, OpenBotAgentPolicyOverrides),
});
export type OpenBotHostAdminPolicies = typeof OpenBotHostAdminPolicies.Type;

const OPENBOT_AUDIT_OUTCOMES = ["succeeded", "denied", "failed"] as const;
export const OpenBotAuditOutcome = Schema.Literals(OPENBOT_AUDIT_OUTCOMES);
export type OpenBotAuditOutcome = typeof OpenBotAuditOutcome.Type;

export const OpenBotServerAuditEntry = Schema.Struct({
  id: Id,
  at: Schema.String,
  actor: Schema.String.check(Schema.isMaxLength(256)),
  action: Schema.String.check(Schema.isMaxLength(256)),
  target: Schema.String.check(Schema.isMaxLength(256)),
  summary: Schema.String.check(Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.auditText)),
  outcome: OpenBotAuditOutcome,
});
export type OpenBotServerAuditEntry = typeof OpenBotServerAuditEntry.Type;

export const OpenBotAdminPoliciesSnapshot = Schema.Struct({
  policies: OpenBotHostAdminPolicies,
  systemTimezone: Schema.String,
  auditCount: Schema.Int,
  recentAudit: Schema.Array(OpenBotServerAuditEntry),
  updatedAt: Schema.String,
});
export type OpenBotAdminPoliciesSnapshot = typeof OpenBotAdminPoliciesSnapshot.Type;

export const OpenBotAdminPoliciesPatch = Schema.Struct({
  sharedPersonality: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.sharedPersonality)),
  ),
  sharedInstructions: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.sharedInstructions)),
  ),
  timezone: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(OPENBOT_ADMIN_POLICY_LIMITS.timezone))),
  ),
  maxTurnsPerRun: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  maxAgents: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  browsingMemoryEnabled: Schema.optionalKey(Schema.Boolean),
  showAcpNotes: Schema.optionalKey(Schema.Boolean),
  defaultLocale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
  notificationDefaults: Schema.optionalKey(OpenBotNotificationRule),
});
export type OpenBotAdminPoliciesPatch = typeof OpenBotAdminPoliciesPatch.Type;

export const OpenBotAdminPoliciesAction = Schema.Union([
  Schema.TaggedStruct("updatePolicies", {
    patch: OpenBotAdminPoliciesPatch,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setNotificationException", {
    scopeKey: Id,
    rule: OpenBotNotificationRule,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("removeNotificationException", {
    scopeKey: Id,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setAgentOverrides", {
    agentId: Id,
    overrides: Schema.NullOr(OpenBotAgentPolicyOverrides),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("listAudit", {
    limit: Schema.optionalKey(Schema.Int),
    action: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  }),
  Schema.TaggedStruct("clearAudit", {
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
]);
export type OpenBotAdminPoliciesAction = typeof OpenBotAdminPoliciesAction.Type;

export const OpenBotAdminPoliciesResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotAdminPoliciesSnapshot,
  }),
  Schema.TaggedStruct("audit", {
    entries: Schema.Array(OpenBotServerAuditEntry),
    total: Schema.Int,
  }),
]);
export type OpenBotAdminPoliciesResult = typeof OpenBotAdminPoliciesResult.Type;
