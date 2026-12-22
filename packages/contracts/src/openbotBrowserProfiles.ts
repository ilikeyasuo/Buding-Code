import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotBrowserProxyScheme = Schema.Literals(["socks5", "http", "https"]);
export type OpenBotBrowserProxyScheme = typeof OpenBotBrowserProxyScheme.Type;

export const OpenBotBrowserProxyFailure = Schema.Literals([
  "signIn",
  "unreachable",
  "offline",
  "address",
]);
export type OpenBotBrowserProxyFailure = typeof OpenBotBrowserProxyFailure.Type;

export const OpenBotBrowserProfile = Schema.Struct({
  id: Id,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  hue: Schema.Int,
  partition: Schema.String,
  proxyId: Schema.NullOr(Id),
});
export type OpenBotBrowserProfile = typeof OpenBotBrowserProfile.Type;

export const OpenBotBrowserTabProfileBadge = Schema.Struct({
  tabId: Id,
  name: Schema.NullOr(Schema.String),
  hue: Schema.NullOr(Schema.Int),
});
export type OpenBotBrowserTabProfileBadge = typeof OpenBotBrowserTabProfileBadge.Type;

export const OpenBotBrowserProxy = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("address"),
    id: Id,
    scheme: OpenBotBrowserProxyScheme,
    host: Schema.String,
    port: Schema.Int,
    username: Schema.NullOr(Schema.String),
    hasPassword: Schema.Boolean,
    address: Schema.String,
    profileIds: Schema.optionalKey(Schema.Array(Id)),
    failure: Schema.optionalKey(Schema.NullOr(OpenBotBrowserProxyFailure)),
  }),
  Schema.Struct({
    kind: Schema.Literal("computer"),
    id: Id,
    memberId: Id,
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    online: Schema.optionalKey(Schema.Boolean),
    mine: Schema.optionalKey(Schema.Boolean),
    profileIds: Schema.optionalKey(Schema.Array(Id)),
    failure: Schema.optionalKey(Schema.NullOr(OpenBotBrowserProxyFailure)),
  }),
]);
export type OpenBotBrowserProxy = typeof OpenBotBrowserProxy.Type;

export const OpenBotAgentBrowserProfile = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("shared") }),
  Schema.Struct({ kind: Schema.Literal("agent") }),
  Schema.Struct({ kind: Schema.Literal("profile"), profileId: Id }),
]);
export type OpenBotAgentBrowserProfile = typeof OpenBotAgentBrowserProfile.Type;

export const OpenBotBrowserProfilesSnapshot = Schema.Struct({
  profiles: Schema.Array(OpenBotBrowserProfile),
  proxies: Schema.Array(OpenBotBrowserProxy),
  assignments: Schema.Record(Id, Id),
  agentProfiles: Schema.Record(Id, OpenBotAgentBrowserProfile),
  tabProfiles: Schema.optionalKey(Schema.Array(OpenBotBrowserTabProfileBadge)),
});
export type OpenBotBrowserProfilesSnapshot = typeof OpenBotBrowserProfilesSnapshot.Type;

export const OpenBotBrowserProfilesAction = Schema.Union([
  Schema.TaggedStruct("createProfile", {
    name: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
    hue: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("updateProfile", {
    profileId: Id,
    name: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
    hue: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("clear", {
    profileId: Schema.optionalKey(Id),
    agentId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("clearProfileData", {
    profileId: Schema.optionalKey(Id),
    agentId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("deleteProfile", {
    profileId: Id,
  }),
  Schema.TaggedStruct("setAgentProfile", {
    agentId: Id,
    profile: OpenBotAgentBrowserProfile,
  }),
  Schema.TaggedStruct("saveProxy", {
    proxyId: Schema.optionalKey(Id),
    address: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
    previousAddress: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
    keepPassword: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("deleteProxy", {
    proxyId: Id,
    profileIds: Schema.optionalKey(Schema.Array(Id)),
  }),
  Schema.TaggedStruct("assignProfileProxy", {
    profileId: Id,
    proxyId: Schema.NullOr(Id),
  }),
  Schema.TaggedStruct("ensureComputerProxy", {
    memberId: Id,
  }),
]);
export type OpenBotBrowserProfilesAction = typeof OpenBotBrowserProfilesAction.Type;

export const OpenBotBrowserProfilesResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotBrowserProfilesSnapshot,
  }),
  Schema.TaggedStruct("profile", {
    profile: OpenBotBrowserProfile,
    snapshot: OpenBotBrowserProfilesSnapshot,
  }),
  Schema.TaggedStruct("proxy", {
    proxy: OpenBotBrowserProxy,
    snapshot: OpenBotBrowserProfilesSnapshot,
  }),
]);
export type OpenBotBrowserProfilesResult = typeof OpenBotBrowserProfilesResult.Type;
