import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotBrowserProxyScheme = Schema.Literals(["socks5", "http", "https"]);
export type OpenBotBrowserProxyScheme = typeof OpenBotBrowserProxyScheme.Type;

export const OpenBotBrowserProfile = Schema.Struct({
  id: Id,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  hue: Schema.Int,
  partition: Schema.String,
  proxyId: Schema.NullOr(Id),
});
export type OpenBotBrowserProfile = typeof OpenBotBrowserProfile.Type;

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
  }),
  Schema.Struct({
    kind: Schema.Literal("computer"),
    id: Id,
    memberId: Id,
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
  Schema.TaggedStruct("deleteProfile", {
    profileId: Id,
  }),
  Schema.TaggedStruct("setAgentProfile", {
    agentId: Id,
    profile: OpenBotAgentBrowserProfile,
  }),
  Schema.TaggedStruct("saveProxy", {
    proxyId: Schema.optionalKey(Id),
    address: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
    previousAddress: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
    keepPassword: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("deleteProxy", {
    proxyId: Id,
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
