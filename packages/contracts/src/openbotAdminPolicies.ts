import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const MediaModelId = Schema.NonEmptyString.check(Schema.isMaxLength(80));
const MediaSpecValue = Schema.NonEmptyString.check(Schema.isMaxLength(16));

export const OPENBOT_ADMIN_POLICY_LIMITS = {
  sharedPersonality: 16_000,
  sharedInstructions: 32_000,
  timezone: 128,
  maxTurnsPerRun: 128,
  maxAgents: 500,
  defaultMaxAgents: 100,
  maxAgentTaskLimit: 64,
  defaultAgentTaskLimit: 4,
  defaultAgentMemoryLimit: 256,
  notificationExceptions: 1_000,
  auditEntries: 1_000,
  auditText: 1_000,
} as const;

export const OPENBOT_AGENT_MEMORY_LIMITS = [64, 128, 256, 512] as const;
export const OpenBotAgentMemoryLimit = Schema.Literals(OPENBOT_AGENT_MEMORY_LIMITS);
export type OpenBotAgentMemoryLimit = typeof OpenBotAgentMemoryLimit.Type;

export const OpenBotTurnLimit = Schema.Union([Schema.Int, Schema.Literal("unlimited")]);
export type OpenBotTurnLimit = typeof OpenBotTurnLimit.Type;

export const OPENBOT_BUSY_MESSAGE_MODES = ["queue", "steer"] as const;
export const OpenBotBusyMessageMode = Schema.Literals(OPENBOT_BUSY_MESSAGE_MODES);
export type OpenBotBusyMessageMode = typeof OpenBotBusyMessageMode.Type;
export const OPENBOT_DEFAULT_BUSY_MESSAGE_MODE: OpenBotBusyMessageMode = "steer";

export const OPENBOT_AGENT_DEFAULT_KEYS = [
  "allowAutomation",
  "allowNewChat",
  "quickAcknowledgement",
] as const;
export type OpenBotAgentDefaultKey = (typeof OPENBOT_AGENT_DEFAULT_KEYS)[number];

export const OPENBOT_AGENT_DEFAULT_SETTING_KEYS = [
  "allowAutomation",
  "allowNewChat",
  "quickAcknowledgement",
  "busyMessageMode",
] as const;
export const OpenBotAgentDefaultSetting = Schema.Literals(OPENBOT_AGENT_DEFAULT_SETTING_KEYS);
export type OpenBotAgentDefaultSetting = typeof OpenBotAgentDefaultSetting.Type;

export const OPENBOT_AGENT_DEFAULT_CHOICES = ["default", "on", "off"] as const;
export const OpenBotAgentDefaultChoice = Schema.Literals(OPENBOT_AGENT_DEFAULT_CHOICES);
export type OpenBotAgentDefaultChoice = typeof OpenBotAgentDefaultChoice.Type;

export const OPENBOT_AGENT_DEFAULTS_LIMITS = {
  defaultPlanStartAfterMs: 10_000,
  minPlanStartAfterMs: 5_000,
  maxPlanStartAfterMs: 2_147_483_647,
  defaultAutomationRunsPerHour: 30,
  minAutomationRunsPerHour: 1,
  maxAutomationRunsPerHour: 10_000,
  maxAgents: 1_000,
} as const;

export const OpenBotAgentDefaults = Schema.Struct({
  allowAutomation: Schema.Boolean,
  allowNewChat: Schema.Boolean,
  quickAcknowledgement: Schema.Boolean,
  planStartAfterMs: Schema.NullOr(Schema.Int),
  automationRunsPerHour: Schema.Int,
  commitCoAuthor: Schema.Boolean,
});
export type OpenBotAgentDefaults = typeof OpenBotAgentDefaults.Type;

export const OPENBOT_DEFAULT_AGENT_DEFAULTS: OpenBotAgentDefaults = {
  allowAutomation: false,
  allowNewChat: true,
  quickAcknowledgement: false,
  planStartAfterMs: OPENBOT_AGENT_DEFAULTS_LIMITS.defaultPlanStartAfterMs,
  automationRunsPerHour: OPENBOT_AGENT_DEFAULTS_LIMITS.defaultAutomationRunsPerHour,
  commitCoAuthor: true,
};

export const OpenBotAgentDefaultsPatch = Schema.Struct({
  allowAutomation: Schema.optionalKey(Schema.Boolean),
  allowNewChat: Schema.optionalKey(Schema.Boolean),
  quickAcknowledgement: Schema.optionalKey(Schema.Boolean),
  planStartAfterMs: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  automationRunsPerHour: Schema.optionalKey(Schema.Int),
  commitCoAuthor: Schema.optionalKey(Schema.Boolean),
  busyMessageMode: Schema.optionalKey(OpenBotBusyMessageMode),
});
export type OpenBotAgentDefaultsPatch = typeof OpenBotAgentDefaultsPatch.Type;

export const OpenBotAgentDefaultsAgentValues = Schema.Struct({
  agentId: Id,
  allowAutomation: Schema.NullOr(Schema.Boolean),
  allowNewChat: Schema.NullOr(Schema.Boolean),
  quickAcknowledgement: Schema.NullOr(Schema.Boolean),
  busyMessageMode: Schema.NullOr(OpenBotBusyMessageMode),
});
export type OpenBotAgentDefaultsAgentValues = typeof OpenBotAgentDefaultsAgentValues.Type;

export const OpenBotAgentDefaultsOverview = Schema.Struct({
  defaults: OpenBotAgentDefaults,
  busyMessageMode: OpenBotBusyMessageMode,
  agents: Schema.Array(OpenBotAgentDefaultsAgentValues),
});
export type OpenBotAgentDefaultsOverview = typeof OpenBotAgentDefaultsOverview.Type;

export const OpenBotPlanCardSettings = Schema.Struct({
  quickAcknowledgement: Schema.Boolean,
});
export type OpenBotPlanCardSettings = typeof OpenBotPlanCardSettings.Type;

export const OpenBotBrowserComputerSharing = Schema.Struct({
  sharing: Schema.Boolean,
});
export type OpenBotBrowserComputerSharing = typeof OpenBotBrowserComputerSharing.Type;

export const OPENBOT_CLAUDE_COMPACT_WINDOW_MIN_TOKENS = 100_000;
export const OPENBOT_CLAUDE_COMPACT_WINDOW_MAX_TOKENS = 1_000_000;
export const OPENBOT_CLAUDE_COMPACT_WINDOW_CHOICES = [
  null,
  100_000,
  150_000,
  200_000,
  300_000,
  400_000,
  600_000,
  800_000,
  1_000_000,
] as const;
export const OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS = 200_000;

export const OpenBotClaudeCompactWindowSetting = Schema.Struct({
  tokens: Schema.NullOr(Schema.Int),
});
export type OpenBotClaudeCompactWindowSetting = typeof OpenBotClaudeCompactWindowSetting.Type;

export const OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "pi",
  "inception",
  "deepseek",
  "openrouter",
] as const;
export const OpenBotContextCompactionSizeProvider = Schema.Literals(
  OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS,
);
export type OpenBotContextCompactionSizeProvider = typeof OpenBotContextCompactionSizeProvider.Type;
export const OPENBOT_DEFAULT_CONTEXT_COMPACTION_SIZE = 200_000;

export const OpenBotContextCompactionSize = Schema.Struct({
  provider: OpenBotContextCompactionSizeProvider,
  tokens: Schema.NullOr(Schema.Int),
});
export type OpenBotContextCompactionSize = typeof OpenBotContextCompactionSize.Type;

export const OpenBotContextCompactionSizes = Schema.Struct({
  sizes: Schema.Array(OpenBotContextCompactionSize),
});
export type OpenBotContextCompactionSizes = typeof OpenBotContextCompactionSizes.Type;

export const OPENBOT_MEDIA_APPROVAL_CREDITS_MIN = 0;
export const OPENBOT_MEDIA_APPROVAL_CREDITS_MAX = 100_000;
export const OPENBOT_MEDIA_APPROVAL_LIMITS = {
  maxModels: 200,
  maxPromptLength: 4_000,
  maxDurationSeconds: 600,
} as const;

export const OpenBotMediaApprovalCreditsSetting = Schema.Struct({
  agents: Schema.Boolean,
  askWhenBlocked: Schema.Boolean,
  credits: Schema.Int,
  imageModel: Schema.NullOr(MediaModelId),
  videoModel: Schema.NullOr(MediaModelId),
});
export type OpenBotMediaApprovalCreditsSetting = typeof OpenBotMediaApprovalCreditsSetting.Type;

export const OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS: OpenBotMediaApprovalCreditsSetting = {
  agents: true,
  askWhenBlocked: false,
  credits: OPENBOT_MEDIA_APPROVAL_CREDITS_MAX,
  imageModel: null,
  videoModel: null,
};

export const OpenBotMediaApprovalCreditsPatch = Schema.Struct({
  agents: Schema.optionalKey(Schema.Boolean),
  askWhenBlocked: Schema.optionalKey(Schema.Boolean),
  credits: Schema.optionalKey(Schema.Int),
  imageModel: Schema.optionalKey(Schema.NullOr(MediaModelId)),
  videoModel: Schema.optionalKey(Schema.NullOr(MediaModelId)),
});
export type OpenBotMediaApprovalCreditsPatch = typeof OpenBotMediaApprovalCreditsPatch.Type;

export const OpenBotApprovalRequestId = Schema.Union([Id, Schema.Int]);
export type OpenBotApprovalRequestId = typeof OpenBotApprovalRequestId.Type;

export const OPENBOT_CREDIT_MEDIA_KINDS = ["image", "video"] as const;
export const OpenBotCreditMediaKind = Schema.Literals(OPENBOT_CREDIT_MEDIA_KINDS);
export type OpenBotCreditMediaKind = typeof OpenBotCreditMediaKind.Type;

export const OPENBOT_CREDIT_MEDIA_PRICE_UNITS = ["item", "second"] as const;
export const OpenBotCreditMediaPriceUnit = Schema.Literals(OPENBOT_CREDIT_MEDIA_PRICE_UNITS);
export type OpenBotCreditMediaPriceUnit = typeof OpenBotCreditMediaPriceUnit.Type;

export const OpenBotCreditMediaPrice = Schema.Struct({
  resolution: Schema.NullOr(MediaSpecValue),
  unit: OpenBotCreditMediaPriceUnit,
  credits: Schema.Number,
  silentCredits: Schema.NullOr(Schema.Number),
});
export type OpenBotCreditMediaPrice = typeof OpenBotCreditMediaPrice.Type;

export const OpenBotCreditMediaModel = Schema.Struct({
  id: MediaModelId,
  kind: OpenBotCreditMediaKind,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(120)),
  maker: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  variant: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(40))),
  aspects: Schema.Array(MediaSpecValue),
  defaultAspect: Schema.NullOr(MediaSpecValue),
  resolutions: Schema.Array(MediaSpecValue),
  defaultResolution: Schema.NullOr(MediaSpecValue),
  durations: Schema.Array(Schema.Int),
  defaultDuration: Schema.NullOr(Schema.Int),
  frames: Schema.Literals([0, 1, 2]),
  references: Schema.Int,
  audio: Schema.Boolean,
  maxCount: Schema.Int,
  promptRequired: Schema.Boolean,
  prices: Schema.Array(OpenBotCreditMediaPrice),
  welcome: Schema.optionalKey(Schema.Literal(true)),
});
export type OpenBotCreditMediaModel = typeof OpenBotCreditMediaModel.Type;

export const OpenBotMediaApprovalChoice = Schema.Struct({
  model: MediaModelId,
  aspect: Schema.NullOr(MediaSpecValue),
  resolution: Schema.NullOr(MediaSpecValue),
  duration: Schema.NullOr(Schema.Int),
  audio: Schema.Boolean,
});
export type OpenBotMediaApprovalChoice = typeof OpenBotMediaApprovalChoice.Type;

export const OpenBotMediaApprovalBalance = Schema.Struct({
  available: Schema.Number,
  welcome: Schema.Number,
});
export type OpenBotMediaApprovalBalance = typeof OpenBotMediaApprovalBalance.Type;

export const OpenBotMediaApprovalOffer = Schema.Struct({
  kind: OpenBotCreditMediaKind,
  prompt: Schema.String.check(Schema.isMaxLength(OPENBOT_MEDIA_APPROVAL_LIMITS.maxPromptLength)),
  agentModel: MediaModelId,
  choice: OpenBotMediaApprovalChoice,
  defaultModel: Schema.NullOr(MediaModelId),
  canSetDefault: Schema.Boolean,
  models: Schema.Array(OpenBotCreditMediaModel),
  balance: Schema.optionalKey(OpenBotMediaApprovalBalance),
});
export type OpenBotMediaApprovalOffer = typeof OpenBotMediaApprovalOffer.Type;

export const OPENBOT_CREDITS_HOLD_REASONS = ["balance", "agentsOff"] as const;
export const OpenBotCreditsHoldReason = Schema.Literals(OPENBOT_CREDITS_HOLD_REASONS);
export type OpenBotCreditsHoldReason = typeof OpenBotCreditsHoldReason.Type;

export const OPENBOT_CREDITS_HOLD_ACTIONS = ["continue", "enable", "skip", "mute", "own"] as const;
export const OpenBotCreditsHoldAction = Schema.Literals(OPENBOT_CREDITS_HOLD_ACTIONS);
export type OpenBotCreditsHoldAction = typeof OpenBotCreditsHoldAction.Type;

export const OPENBOT_CREDITS_HOLD_LIMITS = {
  maxCalls: 1_000,
  maxAmount: 1_000_000_000,
} as const;

export const OpenBotCreditsHold = Schema.Struct({
  reason: OpenBotCreditsHoldReason,
  images: Schema.Int,
  videos: Schema.Int,
  cost: Schema.Number,
  balance: Schema.NullOr(Schema.Number),
  canEnable: Schema.Boolean,
  own: Schema.optionalKey(Schema.Number),
});
export type OpenBotCreditsHold = typeof OpenBotCreditsHold.Type;

export const OpenBotMediaApprovalRead = Schema.Struct({
  media: Schema.NullOr(OpenBotMediaApprovalOffer),
  hold: Schema.NullOr(OpenBotCreditsHold),
});
export type OpenBotMediaApprovalRead = typeof OpenBotMediaApprovalRead.Type;

export function isOpenBotCompactWindowTokens(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= OPENBOT_CLAUDE_COMPACT_WINDOW_MIN_TOKENS &&
      value <= OPENBOT_CLAUDE_COMPACT_WINDOW_MAX_TOKENS)
  );
}

export function isOpenBotPlanStartAfterMs(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value % 1_000 === 0 &&
      value >= OPENBOT_AGENT_DEFAULTS_LIMITS.minPlanStartAfterMs &&
      value <= OPENBOT_AGENT_DEFAULTS_LIMITS.maxPlanStartAfterMs)
  );
}

export function isOpenBotAutomationRunsPerHour(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= OPENBOT_AGENT_DEFAULTS_LIMITS.minAutomationRunsPerHour &&
    value <= OPENBOT_AGENT_DEFAULTS_LIMITS.maxAutomationRunsPerHour
  );
}

export function openBotAgentDefaultChoiceValues(
  setting: OpenBotAgentDefaultSetting,
  choice: OpenBotAgentDefaultChoice,
): Partial<Omit<OpenBotAgentDefaultsAgentValues, "agentId">> {
  if (setting === "busyMessageMode") {
    return { busyMessageMode: choice === "default" ? null : choice === "on" ? "steer" : "queue" };
  }
  return { [setting]: choice === "default" ? null : choice === "on" };
}

export function openBotClaudeCompactWindowSizes(saved: number | null): (number | null)[] {
  const sizes = new Set<number>();
  for (const size of [...OPENBOT_CLAUDE_COMPACT_WINDOW_CHOICES, saved]) {
    if (size !== null) sizes.add(size);
  }
  return [null, ...[...sizes].sort((a, b) => a - b)];
}

export const OpenBotUsageLimitedAgent = Schema.Struct({
  agentId: Id,
  resetsAt: Schema.NullOr(Schema.Number),
});
export type OpenBotUsageLimitedAgent = typeof OpenBotUsageLimitedAgent.Type;

export const OpenBotUsageLimitedModel = Schema.Struct({
  providerInstanceId: Id,
  model: Id,
  resetsAt: Schema.NullOr(Schema.Number),
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  failureClass: Schema.optionalKey(
    Schema.NullOr(
      Schema.Literals([
        "usage_limit",
        "transient",
        "refused",
        "not_offered",
        "unlicensed",
        "spent",
      ]),
    ),
  ),
});
export type OpenBotUsageLimitedModel = typeof OpenBotUsageLimitedModel.Type;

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
  allowAutomation: Schema.optionalKey(Schema.Boolean),
  allowNewChat: Schema.optionalKey(Schema.Boolean),
  quickAcknowledgement: Schema.optionalKey(Schema.Boolean),
  busyMessageMode: Schema.optionalKey(OpenBotBusyMessageMode),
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
  turnLimit: Schema.optionalKey(Schema.NullOr(OpenBotTurnLimit)),
  maxAgents: Schema.NullOr(Schema.Int),
  agentTaskLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  agentMemoryLimit: Schema.optionalKey(Schema.NullOr(OpenBotAgentMemoryLimit)),
  browsingMemoryEnabled: Schema.Boolean,
  showAcpNotes: Schema.optionalKey(Schema.Boolean),
  defaultLocale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
  notificationDefaults: OpenBotNotificationRule,
  notificationExceptions: Schema.Record(Schema.String, OpenBotNotificationRule),
  agentAccessMatrix: Schema.Record(Schema.String, OpenBotAgentPolicyOverrides),
  agentDefaults: Schema.optionalKey(OpenBotAgentDefaults),
  busyMessageMode: Schema.optionalKey(OpenBotBusyMessageMode),
  browserComputerSharing: Schema.optionalKey(OpenBotBrowserComputerSharing),
  browserComputerSharingByServer: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  claudeCompactWindow: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  contextCompactionSizes: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.Int)),
  ),
  mediaApprovalCredits: Schema.optionalKey(OpenBotMediaApprovalCreditsSetting),
  creditsAskMutedMembers: Schema.optionalKey(Schema.Array(Id)),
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
  turnLimit: Schema.optionalKey(Schema.NullOr(OpenBotTurnLimit)),
  maxAgents: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  agentTaskLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  agentMemoryLimit: Schema.optionalKey(Schema.NullOr(OpenBotAgentMemoryLimit)),
  browsingMemoryEnabled: Schema.optionalKey(Schema.Boolean),
  showAcpNotes: Schema.optionalKey(Schema.Boolean),
  defaultLocale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
  notificationDefaults: Schema.optionalKey(OpenBotNotificationRule),
  agentDefaults: Schema.optionalKey(OpenBotAgentDefaultsPatch),
  busyMessageMode: Schema.optionalKey(OpenBotBusyMessageMode),
  browserComputerSharing: Schema.optionalKey(OpenBotBrowserComputerSharing),
  claudeCompactWindow: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  mediaApprovalCredits: Schema.optionalKey(OpenBotMediaApprovalCreditsPatch),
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
  Schema.TaggedStruct("usageLimitStatus", {}),
  Schema.TaggedStruct("resetUsageLimit", {
    providerInstanceId: Schema.optionalKey(Id),
    model: Schema.optionalKey(Id),
    kind: Schema.optionalKey(Schema.Literals(["account", "credential", "all"])),
  }),
  Schema.TaggedStruct("getPlanCard", {
    agentId: Id,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("updatePlanCard", {
    agentId: Id,
    quickAcknowledgement: Schema.Boolean,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("getBrowserComputerSharing", {
    serverId: Schema.optionalKey(Id),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setBrowserComputerSharing", {
    sharing: Schema.Boolean,
    serverId: Schema.optionalKey(Id),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("getAgentDefaults", {
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("updateAgentDefaults", {
    patch: OpenBotAgentDefaultsPatch,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setAgentDefaultChoice", {
    agentIds: Schema.Array(Id),
    setting: OpenBotAgentDefaultSetting,
    choice: OpenBotAgentDefaultChoice,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("getClaudeCompactWindow", {
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setClaudeCompactWindow", {
    tokens: Schema.NullOr(Schema.Int),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("getContextCompactionSizes", {
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setContextCompactionSize", {
    provider: OpenBotContextCompactionSizeProvider,
    tokens: Schema.NullOr(Schema.Int),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("getMediaApprovalCredits", {
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("updateMediaApprovalCredits", {
    patch: OpenBotMediaApprovalCreditsPatch,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("readCreditsAskMuted", {
    memberId: Schema.optionalKey(Id),
    canAdminister: Schema.optionalKey(Schema.Boolean),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("setCreditsAskMuted", {
    muted: Schema.Boolean,
    memberId: Schema.optionalKey(Id),
    canAdminister: Schema.optionalKey(Schema.Boolean),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("readMediaApproval", {
    agentId: Id,
    requestId: OpenBotApprovalRequestId,
    canAdminister: Schema.optionalKey(Schema.Boolean),
    owner: Schema.optionalKey(Schema.Boolean),
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("respondToMediaApproval", {
    agentId: Id,
    requestId: OpenBotApprovalRequestId,
    choice: OpenBotMediaApprovalChoice,
    actor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("respondToCreditsHold", {
    agentId: Id,
    requestId: OpenBotApprovalRequestId,
    action: OpenBotCreditsHoldAction,
    memberId: Schema.optionalKey(Id),
    canAdminister: Schema.optionalKey(Schema.Boolean),
    owner: Schema.optionalKey(Schema.Boolean),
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
  Schema.TaggedStruct("usageLimits", {
    limitedAgents: Schema.Array(OpenBotUsageLimitedAgent),
    limitedModels: Schema.Array(OpenBotUsageLimitedModel),
    failedModels: Schema.Array(OpenBotUsageLimitedModel),
  }),
  Schema.TaggedStruct("planCard", {
    agentId: Id,
    quickAcknowledgement: Schema.Boolean,
  }),
  Schema.TaggedStruct("browserComputerSharing", {
    sharing: Schema.Boolean,
    serverId: Schema.NullOr(Id),
  }),
  Schema.TaggedStruct("agentDefaults", {
    overview: OpenBotAgentDefaultsOverview,
  }),
  Schema.TaggedStruct("claudeCompactWindow", {
    tokens: Schema.NullOr(Schema.Int),
  }),
  Schema.TaggedStruct("contextCompactionSizes", {
    sizes: Schema.Array(OpenBotContextCompactionSize),
  }),
  Schema.TaggedStruct("mediaApprovalCredits", {
    settings: OpenBotMediaApprovalCreditsSetting,
  }),
  Schema.TaggedStruct("creditsAskMuted", {
    muted: Schema.Boolean,
  }),
  Schema.TaggedStruct("mediaApproval", {
    media: Schema.NullOr(OpenBotMediaApprovalOffer),
    hold: Schema.NullOr(OpenBotCreditsHold),
  }),
  Schema.TaggedStruct("mediaApprovalResponded", {
    agentId: Id,
    requestId: OpenBotApprovalRequestId,
    choice: OpenBotMediaApprovalChoice,
  }),
  Schema.TaggedStruct("creditsHold", {
    hold: Schema.NullOr(OpenBotCreditsHold),
  }),
]);
export type OpenBotAdminPoliciesResult = typeof OpenBotAdminPoliciesResult.Type;
