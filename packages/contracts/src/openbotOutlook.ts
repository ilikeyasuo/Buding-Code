import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OPENBOT_OUTLOOK_APPS = ["mail", "calendar"] as const;
export const OpenBotOutlookApp = Schema.Literals(OPENBOT_OUTLOOK_APPS);
export type OpenBotOutlookApp = typeof OpenBotOutlookApp.Type;

export const OpenBotOutlookAccountStatus = Schema.Literals(["connected", "expired", "error"]);
export type OpenBotOutlookAccountStatus = typeof OpenBotOutlookAccountStatus.Type;

export const OpenBotOutlookAccount = Schema.Struct({
  id: Id,
  email: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  apps: Schema.Array(OpenBotOutlookApp),
  scopes: Schema.Array(Schema.String),
  connectedAt: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
  hasRefreshToken: Schema.Boolean,
  status: OpenBotOutlookAccountStatus,
  lastError: Schema.NullOr(Schema.String),
  allowedAgentIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OpenBotOutlookAccount = typeof OpenBotOutlookAccount.Type;

export const OpenBotOutlookOAuthConfig = Schema.Struct({
  clientId: Schema.NullOr(Schema.String),
  hasClientSecret: Schema.Boolean,
  redirectUri: Schema.NullOr(Schema.String),
  tenantId: Schema.String,
});
export type OpenBotOutlookOAuthConfig = typeof OpenBotOutlookOAuthConfig.Type;

export const OpenBotOutlookPendingSendConfirmation = Schema.Struct({
  id: Id,
  agentId: Schema.String,
  accountId: Id,
  draftId: Id,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  subject: Schema.String,
  bodyPreview: Schema.String,
  body: Schema.optionalKey(Schema.String),
  bodyCut: Schema.optionalKey(Schema.Boolean),
  attachments: Schema.optionalKey(Schema.Array(Schema.String)),
  changeKey: Schema.optionalKey(Schema.String),
  conversationId: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
export type OpenBotOutlookPendingSendConfirmation =
  typeof OpenBotOutlookPendingSendConfirmation.Type;

export const OpenBotOutlookSnapshot = Schema.Struct({
  accounts: Schema.Array(OpenBotOutlookAccount),
  oauthConfig: OpenBotOutlookOAuthConfig,
  pendingOAuthCount: Schema.Int,
  pendingSendConfirmations: Schema.Array(OpenBotOutlookPendingSendConfirmation),
});
export type OpenBotOutlookSnapshot = typeof OpenBotOutlookSnapshot.Type;

export const OpenBotOutlookAction = Schema.Union([
  Schema.TaggedStruct("setOAuthConfig", {
    clientId: Schema.NullOr(Schema.String),
    clientSecret: Schema.optionalKey(Schema.NullOr(Schema.String)),
    redirectUri: Schema.optionalKey(Schema.NullOr(Schema.String)),
    tenantId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("startOAuth", {
    apps: Schema.Array(OpenBotOutlookApp),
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
    apps: Schema.Array(OpenBotOutlookApp),
    scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.TaggedStruct("disconnectAccount", {
    accountId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("refreshToken", {
    accountId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("callTool", {
    app: OpenBotOutlookApp,
    tool: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    accountId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("respondSendConfirmation", {
    confirmationId: Id,
    decision: Schema.Literals(["send", "cancel"]),
  }),
  Schema.TaggedStruct("setAgentAccess", {
    accountId: TrimmedNonEmptyString,
    allowedAgentIds: Schema.Array(Schema.String),
  }),
]);
export type OpenBotOutlookAction = typeof OpenBotOutlookAction.Type;

export const OpenBotOutlookResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotOutlookSnapshot,
  }),
  Schema.TaggedStruct("oauthStarted", {
    authUrl: Schema.String,
    state: Schema.String,
    redirectUri: Schema.String,
    snapshot: OpenBotOutlookSnapshot,
  }),
  Schema.TaggedStruct("toolResult", {
    text: Schema.String,
    isError: Schema.Boolean,
    data: Schema.optionalKey(Schema.Unknown),
  }),
]);
export type OpenBotOutlookResult = typeof OpenBotOutlookResult.Type;
