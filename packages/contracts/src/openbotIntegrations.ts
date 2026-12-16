import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotGitHubRepository = Schema.Struct({
  fullName: Schema.String,
  private: Schema.Boolean,
});
export type OpenBotGitHubRepository = typeof OpenBotGitHubRepository.Type;

export const OpenBotGitHubSnapshot = Schema.Struct({
  connected: Schema.Boolean,
  login: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
  webhookSecretSet: Schema.Boolean,
  webhookPath: Schema.String,
  repositories: Schema.Array(OpenBotGitHubRepository),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotGitHubSnapshot = typeof OpenBotGitHubSnapshot.Type;

export const OpenBotGitHubAction = Schema.Union([
  Schema.TaggedStruct("connect", {
    token: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
    webhookSecret: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("setWebhookSecret", {
    secret: Schema.String,
  }),
  Schema.TaggedStruct("refresh", {}),
  Schema.TaggedStruct("disconnect", {}),
]);
export type OpenBotGitHubAction = typeof OpenBotGitHubAction.Type;

export const OpenBotMessagingPlatform = Schema.Literals([
  "telegram",
  "discord",
  "slack",
  "whatsapp",
]);
export type OpenBotMessagingPlatform = typeof OpenBotMessagingPlatform.Type;

export const OpenBotMessagingState = Schema.Literals(["connected", "disconnected", "error"]);
export type OpenBotMessagingState = typeof OpenBotMessagingState.Type;

export const OpenBotMessagingConnection = Schema.Struct({
  id: Id,
  platform: OpenBotMessagingPlatform,
  name: Schema.String,
  state: OpenBotMessagingState,
  enabled: Schema.Boolean,
  accountLabel: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(Schema.String),
  channelId: Schema.NullOr(Schema.String),
  defaultChatId: Schema.NullOr(Schema.String),
  webhookPath: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type OpenBotMessagingConnection = typeof OpenBotMessagingConnection.Type;

export const OpenBotMessagingSnapshot = Schema.Struct({
  connections: Schema.Array(OpenBotMessagingConnection),
});
export type OpenBotMessagingSnapshot = typeof OpenBotMessagingSnapshot.Type;

export const OpenBotMessagingAction = Schema.Union([
  Schema.TaggedStruct("connect", {
    platform: OpenBotMessagingPlatform,
    name: Schema.NonEmptyString.check(Schema.isMaxLength(120)),
    token: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
    signingSecret: Schema.optionalKey(Schema.String),
    phoneNumberId: Schema.optionalKey(Schema.String),
    verifyToken: Schema.optionalKey(Schema.String),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    defaultChatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("update", {
    id: Id,
    name: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(120))),
    enabled: Schema.optionalKey(Schema.Boolean),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    defaultChatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("disconnect", {
    id: Id,
  }),
  Schema.TaggedStruct("send", {
    connectionId: Id,
    placeId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
    text: Schema.NonEmptyString.check(Schema.isMaxLength(8_000)),
  }),
]);
export type OpenBotMessagingAction = typeof OpenBotMessagingAction.Type;

export const OpenBotMessagingResult = Schema.Union([
  Schema.TaggedStruct("snapshot", { snapshot: OpenBotMessagingSnapshot }),
  Schema.TaggedStruct("sent", { posted: Schema.Boolean }),
]);
export type OpenBotMessagingResult = typeof OpenBotMessagingResult.Type;
