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

export const OpenBotMessagingLiveStatus = Schema.Literals([
  "idle",
  "connecting",
  "connected",
  "reconnecting",
  "disconnected",
  "error",
]);
export type OpenBotMessagingLiveStatus = typeof OpenBotMessagingLiveStatus.Type;

export const OpenBotWhatsAppMode = Schema.Literals(["cloud", "personal"]);
export type OpenBotWhatsAppMode = typeof OpenBotWhatsAppMode.Type;

export const OpenBotMessagingAttachment = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  mimeType: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  dataBase64: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000_000))),
  url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
  sizeBytes: Schema.optionalKey(Schema.Number),
});
export type OpenBotMessagingAttachment = typeof OpenBotMessagingAttachment.Type;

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
  gatewayEnabled: Schema.optionalKey(Schema.Boolean),
  gatewayStatus: Schema.optionalKey(OpenBotMessagingLiveStatus),
  socketModeEnabled: Schema.optionalKey(Schema.Boolean),
  socketModeStatus: Schema.optionalKey(OpenBotMessagingLiveStatus),
  whatsappMode: Schema.optionalKey(OpenBotWhatsAppMode),
  whatsappQr: Schema.optionalKey(Schema.NullOr(Schema.String)),
  whatsappPairingCode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  whatsappStatus: Schema.optionalKey(OpenBotMessagingLiveStatus),
  whatsappPhoneNumber: Schema.optionalKey(Schema.NullOr(Schema.String)),
  everyMessage: Schema.optionalKey(Schema.Boolean),
  readOnly: Schema.optionalKey(Schema.Boolean),
  statusReactions: Schema.optionalKey(Schema.Boolean),
  workingMessage: Schema.optionalKey(Schema.Boolean),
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
    token: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
    appToken: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
    gatewayEnabled: Schema.optionalKey(Schema.Boolean),
    signingSecret: Schema.optionalKey(Schema.String),
    phoneNumberId: Schema.optionalKey(Schema.String),
    verifyToken: Schema.optionalKey(Schema.String),
    whatsappMode: Schema.optionalKey(OpenBotWhatsAppMode),
    everyMessage: Schema.optionalKey(Schema.Boolean),
    readOnly: Schema.optionalKey(Schema.Boolean),
    statusReactions: Schema.optionalKey(Schema.Boolean),
    workingMessage: Schema.optionalKey(Schema.Boolean),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    defaultChatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("update", {
    id: Id,
    name: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(120))),
    enabled: Schema.optionalKey(Schema.Boolean),
    token: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(1024))),
    appToken: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024)))),
    gatewayEnabled: Schema.optionalKey(Schema.Boolean),
    signingSecret: Schema.optionalKey(Schema.NullOr(Schema.String)),
    phoneNumberId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    verifyToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
    whatsappMode: Schema.optionalKey(OpenBotWhatsAppMode),
    everyMessage: Schema.optionalKey(Schema.Boolean),
    readOnly: Schema.optionalKey(Schema.Boolean),
    statusReactions: Schema.optionalKey(Schema.Boolean),
    workingMessage: Schema.optionalKey(Schema.Boolean),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    defaultChatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("disconnect", {
    id: Id,
  }),
  Schema.TaggedStruct("whatsappStartPairing", {
    connectionId: Id,
    phoneNumber: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  }),
  Schema.TaggedStruct("whatsappStopPairing", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("send", {
    connectionId: Id,
    placeId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
    text: Schema.String.check(Schema.isMaxLength(8_000)),
    attachments: Schema.optionalKey(
      Schema.Array(OpenBotMessagingAttachment).check(Schema.isMaxLength(10)),
    ),
  }),
]);
export type OpenBotMessagingAction = typeof OpenBotMessagingAction.Type;

export const OpenBotMessagingResult = Schema.Union([
  Schema.TaggedStruct("snapshot", { snapshot: OpenBotMessagingSnapshot }),
  Schema.TaggedStruct("sent", { posted: Schema.Boolean }),
]);
export type OpenBotMessagingResult = typeof OpenBotMessagingResult.Type;
