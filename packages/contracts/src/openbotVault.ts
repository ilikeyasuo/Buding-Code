import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OPENBOT_VAULT_NOTES_LIMIT = 4096;
export const OPENBOT_VAULT_PASSWORD_LIMIT = 1024;
export const OPENBOT_VAULT_API_KEY_LIMIT = 8192;

export const OpenBotVaultStatus = Schema.Literals(["ready", "unavailable", "unreadable"]);
export type OpenBotVaultStatus = typeof OpenBotVaultStatus.Type;

export const OpenBotVaultCardBrand = Schema.Literals(["visa", "mastercard", "amex", "discover"]);
export type OpenBotVaultCardBrand = typeof OpenBotVaultCardBrand.Type;

export const OpenBotVaultSecretField = Schema.Literals([
  "password",
  "number",
  "securityCode",
  "key",
]);
export type OpenBotVaultSecretField = typeof OpenBotVaultSecretField.Type;

const VaultOriginScope = {
  addedBy: Schema.optionalKey(Schema.String),
  agents: Schema.optionalKey(Schema.Array(Schema.String)),
};

export const OpenBotVaultLoginSummary = Schema.Struct({
  id: Id,
  kind: Schema.Literal("login"),
  website: Schema.String,
  username: Schema.String,
  notes: Schema.String,
  hasPassword: Schema.Boolean,
  hasTwoStep: Schema.Boolean,
  ...VaultOriginScope,
});

export const OpenBotVaultCardSummary = Schema.Struct({
  id: Id,
  kind: Schema.Literal("card"),
  label: Schema.String,
  nameOnCard: Schema.String,
  brand: Schema.NullOr(OpenBotVaultCardBrand),
  last4: Schema.String,
  expMonth: Schema.Int,
  expYear: Schema.Int,
  billingContactId: Schema.NullOr(Schema.String),
  fillSites: Schema.Array(Schema.String),
  ...VaultOriginScope,
});

export const OpenBotVaultContactSummary = Schema.Struct({
  id: Id,
  kind: Schema.Literal("contact"),
  label: Schema.String,
  fullName: Schema.String,
  address: Schema.String,
  address2: Schema.String,
  city: Schema.String,
  region: Schema.String,
  postalCode: Schema.String,
  country: Schema.String,
  phone: Schema.String,
  email: Schema.String,
  ...VaultOriginScope,
});

export const OpenBotVaultApiKeySummary = Schema.Struct({
  id: Id,
  kind: Schema.Literal("apiKey"),
  name: Schema.String,
  notes: Schema.String,
  hasKey: Schema.Boolean,
  ...VaultOriginScope,
});

export const OpenBotVaultItemSummary = Schema.Union([
  OpenBotVaultLoginSummary,
  OpenBotVaultCardSummary,
  OpenBotVaultContactSummary,
  OpenBotVaultApiKeySummary,
]);
export type OpenBotVaultItemSummary = typeof OpenBotVaultItemSummary.Type;

export const OpenBotBitwardenStatus = Schema.Struct({
  connected: Schema.Boolean,
  connecting: Schema.Boolean,
  serverUrl: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotBitwardenStatus = typeof OpenBotBitwardenStatus.Type;

export const OpenBotOnePasswordAccount = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});
export type OpenBotOnePasswordAccount = typeof OpenBotOnePasswordAccount.Type;

export const OpenBotOnePasswordState = Schema.Literals([
  "disconnected",
  "connecting",
  "choose-account",
  "connected",
]);
export type OpenBotOnePasswordState = typeof OpenBotOnePasswordState.Type;

export const OpenBotOnePasswordStatus = Schema.Struct({
  connected: Schema.Boolean,
  connecting: Schema.Boolean,
  state: Schema.optionalKey(OpenBotOnePasswordState),
  accounts: Schema.optionalKey(Schema.Array(OpenBotOnePasswordAccount)),
  appIntegration: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  cliAvailable: Schema.Boolean,
  installingCli: Schema.Boolean,
  canInstallCli: Schema.Boolean,
  cliVersion: Schema.NullOr(Schema.String),
  vaultNames: Schema.Array(Schema.String),
  loginCount: Schema.NullOr(Schema.Int),
  accountLabel: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotOnePasswordStatus = typeof OpenBotOnePasswordStatus.Type;

export const OpenBotProtonPassStatus = Schema.Struct({
  connected: Schema.Boolean,
  signingIn: Schema.Boolean,
  step: Schema.optionalKey(Schema.NullOr(Schema.Literals(["browser", "extra-password", "setup"]))),
  errorCode: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["plan", "expired", "extra-password"])),
  ),
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  methods: Schema.optionalKey(Schema.Array(Schema.Literals(["browser", "key"]))),
  cliAvailable: Schema.Boolean,
  installingCli: Schema.Boolean,
  canInstallCli: Schema.Boolean,
  signInUrl: Schema.NullOr(Schema.String),
  vaultNames: Schema.Array(Schema.String),
  loginCount: Schema.NullOr(Schema.Int),
  account: Schema.NullOr(Schema.String),
  vaultName: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotProtonPassStatus = typeof OpenBotProtonPassStatus.Type;

export const OpenBotLinkAccountState = Schema.Literals([
  "disconnected",
  "pending",
  "connected",
  "expired",
]);
export type OpenBotLinkAccountState = typeof OpenBotLinkAccountState.Type;

export const OpenBotLinkAccountStatus = Schema.Struct({
  state: OpenBotLinkAccountState,
  email: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotLinkAccountStatus = typeof OpenBotLinkAccountStatus.Type;

export const DISCONNECTED_OPENBOT_LINK_ACCOUNT: OpenBotLinkAccountStatus = {
  state: "disconnected",
  email: null,
  error: null,
};

export const OpenBotVaultSecretRequestKind = Schema.Literals([
  "login",
  "card",
  "apiKey",
  "vaultItem",
]);
export type OpenBotVaultSecretRequestKind = typeof OpenBotVaultSecretRequestKind.Type;

export const OpenBotVaultSecretRequestStatus = Schema.Literals(["pending", "approved", "denied"]);
export type OpenBotVaultSecretRequestStatus = typeof OpenBotVaultSecretRequestStatus.Type;

export const OpenBotVaultSecretRequest = Schema.Struct({
  id: Id,
  kind: OpenBotVaultSecretRequestKind,
  agentId: Schema.String,
  website: Schema.NullOr(Schema.String),
  itemId: Schema.NullOr(Schema.String),
  label: Schema.String,
  reason: Schema.String,
  fields: Schema.Array(Schema.String),
  createdAt: Schema.String,
  status: OpenBotVaultSecretRequestStatus,
});
export type OpenBotVaultSecretRequest = typeof OpenBotVaultSecretRequest.Type;

export const OpenBotVaultSnapshot = Schema.Struct({
  status: OpenBotVaultStatus,
  items: Schema.Array(OpenBotVaultItemSummary),
  agentScope: Schema.Boolean,
  bitwarden: OpenBotBitwardenStatus,
  onePassword: Schema.optionalKey(OpenBotOnePasswordStatus),
  onePasswordInstallHint: Schema.NullOr(Schema.String),
  protonPass: OpenBotProtonPassStatus,
  linkAccount: Schema.optionalKey(OpenBotLinkAccountStatus),
  pendingSecretRequests: Schema.Array(OpenBotVaultSecretRequest),
});
export type OpenBotVaultSnapshot = typeof OpenBotVaultSnapshot.Type;

export const OpenBotVaultTwoStepCode = Schema.Struct({
  id: Id,
  code: Schema.String,
  period: Schema.Int,
  remainingMs: Schema.Finite,
});
export type OpenBotVaultTwoStepCode = typeof OpenBotVaultTwoStepCode.Type;

export const OpenBotVaultAction = Schema.Union([
  Schema.TaggedStruct("save", { item: Schema.Unknown }),
  Schema.TaggedStruct("delete", { id: Id }),
  Schema.TaggedStruct("reveal", { id: Id, field: OpenBotVaultSecretField }),
  Schema.TaggedStruct("codes", {}),
  Schema.TaggedStruct("importCsv", { csv: Schema.String }),
  Schema.TaggedStruct("reset", {}),
  Schema.TaggedStruct("reload", {}),
  Schema.TaggedStruct("bitwardenConnect", {
    serverUrl: Schema.String,
    clientId: Schema.String,
    clientSecret: Schema.String,
    masterPassword: Schema.String,
  }),
  Schema.TaggedStruct("bitwardenConnectCli", {
    sessionKey: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
    serverUrl: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("bitwardenDisconnect", {}),
  Schema.TaggedStruct("bitwardenRefresh", {}),
  Schema.TaggedStruct("onePasswordConnect", {
    serviceAccountToken: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  }),
  Schema.TaggedStruct("onePasswordDesktopConnect", {
    account: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("onePasswordDesktopCancel", {}),
  Schema.TaggedStruct("onePasswordDisconnect", {}),
  Schema.TaggedStruct("onePasswordInstallCheck", {}),
  Schema.TaggedStruct("onePasswordInstallCli", {}),
  Schema.TaggedStruct("onePasswordOpenApp", {}),
  Schema.TaggedStruct("protonPassStatus", {}),
  Schema.TaggedStruct("protonPassConfigure", {
    vaultName: Schema.optionalKey(Schema.String),
    cliPath: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("protonPassConnect", {
    key: Schema.optionalKey(Schema.String),
    extraPassword: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("protonPassCancel", {}),
  Schema.TaggedStruct("protonPassInstallCli", {}),
  Schema.TaggedStruct("protonPassSync", {}),
  Schema.TaggedStruct("protonPassDisconnect", {}),
  Schema.TaggedStruct("respondSecretRequest", {
    requestId: Id,
    approved: Schema.Boolean,
    itemId: Schema.optionalKey(Schema.String),
    manualSecret: Schema.optionalKey(Schema.String),
    manualUsername: Schema.optionalKey(Schema.String),
    saveToVault: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("dismissSecretRequest", {
    requestId: Id,
  }),
  Schema.TaggedStruct("linkAccountStatus", {}),
  Schema.TaggedStruct("linkAccountConnect", {
    email: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("linkAccountDisconnect", {}),
  Schema.TaggedStruct("linkAccountSetStatus", {
    state: OpenBotLinkAccountState,
    email: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
    error: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(512)))),
  }),
]);
export type OpenBotVaultAction = typeof OpenBotVaultAction.Type;

export const OpenBotVaultResult = Schema.Union([
  Schema.TaggedStruct("state", { snapshot: OpenBotVaultSnapshot }),
  Schema.TaggedStruct("secret", { value: Schema.String }),
  Schema.TaggedStruct("codes", { codes: Schema.Array(OpenBotVaultTwoStepCode) }),
  Schema.TaggedStruct("imported", {
    imported: Schema.Int,
    skipped: Schema.Int,
    snapshot: OpenBotVaultSnapshot,
  }),
]);
export type OpenBotVaultResult = typeof OpenBotVaultResult.Type;
