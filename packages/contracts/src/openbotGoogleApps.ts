import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const OPENBOT_GOOGLE_APPS = [
  "gmail",
  "calendar",
  "drive",
  "docs",
  "sheets",
  "slides",
] as const;

export const OpenBotGoogleApp = Schema.Literals(OPENBOT_GOOGLE_APPS);
export type OpenBotGoogleApp = typeof OpenBotGoogleApp.Type;

export const OpenBotGoogleAppPermission = Schema.Literals(["none", "read", "write"]);
export type OpenBotGoogleAppPermission = typeof OpenBotGoogleAppPermission.Type;

export const OpenBotGoogleAppsStop = Schema.Literals(["limit", "credits"]);
export type OpenBotGoogleAppsStop = typeof OpenBotGoogleAppsStop.Type;

export const OpenBotGoogleAppCalls = Schema.Struct({
  gmail: Schema.Int,
  calendar: Schema.Int,
  drive: Schema.Int,
  docs: Schema.Int,
  sheets: Schema.Int,
  slides: Schema.Int,
});
export type OpenBotGoogleAppCalls = typeof OpenBotGoogleAppCalls.Type;

export const OpenBotGoogleAppsUsage = Schema.Struct({
  month: Schema.String,
  resetsAt: Schema.Number,
  freeCalls: Schema.Int,
  callsPerCredit: Schema.Int,
  calls: OpenBotGoogleAppCalls,
  paidCredits: Schema.Int,
  limitCredits: Schema.NullOr(Schema.Int),
  stopped: Schema.NullOr(OpenBotGoogleAppsStop),
  dailyDay: Schema.String,
  dailyUsed: Schema.Int,
  dailyLimit: Schema.Int,
  perAgentCalls: Schema.Record(Schema.String, OpenBotGoogleAppCalls),
});
export type OpenBotGoogleAppsUsage = typeof OpenBotGoogleAppsUsage.Type;

export const OpenBotGoogleAppsStopCard = Schema.Struct({
  stop: OpenBotGoogleAppsStop,
  app: OpenBotGoogleApp,
  message: Schema.String,
  resetsAt: Schema.Number,
  limitCredits: Schema.NullOr(Schema.Int),
  callsUsed: Schema.Int,
  allowance: Schema.Int,
});
export type OpenBotGoogleAppsStopCard = typeof OpenBotGoogleAppsStopCard.Type;

export const OpenBotGoogleAppsAccountStatus = Schema.Literals(["connected", "expired", "error"]);
export type OpenBotGoogleAppsAccountStatus = typeof OpenBotGoogleAppsAccountStatus.Type;

export const OpenBotGoogleAppsAccount = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  apps: Schema.Array(OpenBotGoogleApp),
  scopes: Schema.Array(Schema.String),
  connectedAt: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
  hasRefreshToken: Schema.Boolean,
  status: OpenBotGoogleAppsAccountStatus,
  lastError: Schema.NullOr(Schema.String),
});
export type OpenBotGoogleAppsAccount = typeof OpenBotGoogleAppsAccount.Type;

export const OpenBotGoogleAppsAgentPermissions = Schema.Struct({
  gmail: OpenBotGoogleAppPermission,
  calendar: OpenBotGoogleAppPermission,
  drive: OpenBotGoogleAppPermission,
  docs: OpenBotGoogleAppPermission,
  sheets: OpenBotGoogleAppPermission,
  slides: OpenBotGoogleAppPermission,
});
export type OpenBotGoogleAppsAgentPermissions = typeof OpenBotGoogleAppsAgentPermissions.Type;

export const OpenBotGoogleAppsAgentPolicy = Schema.Struct({
  agentId: Schema.String,
  enabled: Schema.Boolean,
  apps: OpenBotGoogleAppsAgentPermissions,
  dailyLimit: Schema.NullOr(Schema.Int),
  allowedAccountIds: Schema.Array(Schema.String),
});
export type OpenBotGoogleAppsAgentPolicy = typeof OpenBotGoogleAppsAgentPolicy.Type;

export const OpenBotGoogleAppsOAuthConfig = Schema.Struct({
  clientId: Schema.NullOr(Schema.String),
  hasClientSecret: Schema.Boolean,
  redirectUri: Schema.NullOr(Schema.String),
});
export type OpenBotGoogleAppsOAuthConfig = typeof OpenBotGoogleAppsOAuthConfig.Type;

export const OpenBotGoogleAppsSnapshot = Schema.Struct({
  accounts: Schema.Array(OpenBotGoogleAppsAccount),
  usage: OpenBotGoogleAppsUsage,
  agentPolicies: Schema.Array(OpenBotGoogleAppsAgentPolicy),
  oauthConfig: OpenBotGoogleAppsOAuthConfig,
  pendingOAuthCount: Schema.Int,
  stopCard: Schema.NullOr(OpenBotGoogleAppsStopCard),
});
export type OpenBotGoogleAppsSnapshot = typeof OpenBotGoogleAppsSnapshot.Type;

export const OpenBotGoogleAppsAction = Schema.Union([
  Schema.TaggedStruct("setOAuthConfig", {
    clientId: Schema.NullOr(Schema.String),
    clientSecret: Schema.optionalKey(Schema.NullOr(Schema.String)),
    redirectUri: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("startOAuth", {
    apps: Schema.Array(OpenBotGoogleApp),
    redirectUri: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("completeOAuth", {
    code: TrimmedNonEmptyString,
    state: TrimmedNonEmptyString,
    redirectUri: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("connectToken", {
    email: TrimmedNonEmptyString,
    displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
    accessToken: TrimmedNonEmptyString,
    refreshToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
    expiresAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    apps: Schema.Array(OpenBotGoogleApp),
    scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.TaggedStruct("disconnectAccount", {
    accountId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("setLimit", {
    limitCredits: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
    ),
  }),
  Schema.TaggedStruct("setDailyLimit", {
    dailyLimit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
  }),
  Schema.TaggedStruct("setAgentPolicy", {
    agentId: TrimmedNonEmptyString,
    enabled: Schema.Boolean,
    apps: OpenBotGoogleAppsAgentPermissions,
    dailyLimit: Schema.optionalKey(
      Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))),
    ),
    allowedAccountIds: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.TaggedStruct("removeAgentPolicy", {
    agentId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("resetUsage", {}),
]);
export type OpenBotGoogleAppsAction = typeof OpenBotGoogleAppsAction.Type;

export const OpenBotGoogleAppsResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotGoogleAppsSnapshot,
  }),
  Schema.TaggedStruct("oauthStarted", {
    authUrl: Schema.String,
    state: Schema.String,
    redirectUri: Schema.String,
    snapshot: OpenBotGoogleAppsSnapshot,
  }),
  Schema.TaggedStruct("usage", {
    usage: OpenBotGoogleAppsUsage,
    stopCard: Schema.NullOr(OpenBotGoogleAppsStopCard),
    snapshot: OpenBotGoogleAppsSnapshot,
  }),
]);
export type OpenBotGoogleAppsResult = typeof OpenBotGoogleAppsResult.Type;
