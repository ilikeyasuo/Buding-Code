import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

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

export const OpenBotOnePasswordStatus = Schema.Struct({
  connected: Schema.Boolean,
  accountLabel: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotOnePasswordStatus = typeof OpenBotOnePasswordStatus.Type;

export const OpenBotVaultSnapshot = Schema.Struct({
  status: OpenBotVaultStatus,
  items: Schema.Array(OpenBotVaultItemSummary),
  agentScope: Schema.Boolean,
  bitwarden: OpenBotBitwardenStatus,
  onePassword: Schema.optionalKey(OpenBotOnePasswordStatus),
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
  Schema.TaggedStruct("bitwardenDisconnect", {}),
  Schema.TaggedStruct("bitwardenRefresh", {}),
  Schema.TaggedStruct("onePasswordConnect", {
    serviceAccountToken: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  }),
  Schema.TaggedStruct("onePasswordDisconnect", {}),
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
