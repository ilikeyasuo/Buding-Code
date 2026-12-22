import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotGitHubRepository = Schema.Struct({
  fullName: Schema.String,
  private: Schema.Boolean,
});
export type OpenBotGitHubRepository = typeof OpenBotGitHubRepository.Type;

export const OpenBotGitHubState = Schema.Literals([
  "disconnected",
  "pending",
  "connected",
  "expired",
]);
export type OpenBotGitHubState = typeof OpenBotGitHubState.Type;

export const OPENBOT_MAX_GITHUB_ACCOUNTS = 10;

export const OpenBotGitHubAccountState = Schema.Literals(["connected", "expired"]);
export type OpenBotGitHubAccountState = typeof OpenBotGitHubAccountState.Type;

export const OpenBotGitHubAccount = Schema.Struct({
  login: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  state: OpenBotGitHubAccountState,
  isDefault: Schema.Boolean,
  repositories: Schema.optionalKey(Schema.Array(OpenBotGitHubRepository)),
});
export type OpenBotGitHubAccount = typeof OpenBotGitHubAccount.Type;

export const OpenBotGitHubSnapshot = Schema.Struct({
  connected: Schema.Boolean,
  state: Schema.optionalKey(OpenBotGitHubState),
  login: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
  defaultLogin: Schema.optionalKey(Schema.NullOr(Schema.String)),
  accounts: Schema.optionalKey(Schema.Array(OpenBotGitHubAccount)),
  userCode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  verificationUri: Schema.optionalKey(Schema.NullOr(Schema.String)),
  webhookSecretSet: Schema.Boolean,
  webhookPath: Schema.String,
  repositories: Schema.Array(OpenBotGitHubRepository),
  botRepos: Schema.optionalKey(Schema.Record(Id, Schema.Array(Schema.String))),
  available: Schema.optionalKey(Schema.Boolean),
  installUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  revokeUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotGitHubSnapshot = typeof OpenBotGitHubSnapshot.Type;

export const OpenBotGitHubAction = Schema.Union([
  Schema.TaggedStruct("connect", {
    token: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
    webhookSecret: Schema.optionalKey(Schema.String),
    makeDefault: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("addAccount", {
    token: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
    webhookSecret: Schema.optionalKey(Schema.String),
    makeDefault: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("setDefaultAccount", {
    login: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.TaggedStruct("removeAccount", {
    login: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.TaggedStruct("startDeviceFlow", {
    clientId: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
  }),
  Schema.TaggedStruct("cancelDeviceFlow", {}),
  Schema.TaggedStruct("setAgentRepos", {
    agentId: Id,
    repositories: Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(200))),
  }),
  Schema.TaggedStruct("setWebhookSecret", {
    secret: Schema.String,
  }),
  Schema.TaggedStruct("refresh", {
    login: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
  }),
  Schema.TaggedStruct("disconnect", {}),
]);
export type OpenBotGitHubAction = typeof OpenBotGitHubAction.Type;

export const OpenBotMessagingPlatform = Schema.Literals([
  "telegram",
  "discord",
  "slack",
  "whatsapp",
  "whatsapp-agent",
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

export const OpenBotWhatsAppSender = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  kind: Schema.Literals(["contact", "group"]),
  name: Schema.String.check(Schema.isMaxLength(256)),
  readOnly: Schema.optionalKey(Schema.Boolean),
  everyMessage: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotWhatsAppSender = typeof OpenBotWhatsAppSender.Type;

export const OpenBotWhatsAppPairingRequest = Schema.Struct({
  code: Schema.NonEmptyString.check(Schema.isMaxLength(16)),
  senderId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  name: Schema.String.check(Schema.isMaxLength(256)),
  expiresAt: Schema.String,
});
export type OpenBotWhatsAppPairingRequest = typeof OpenBotWhatsAppPairingRequest.Type;

export const OpenBotWhatsAppGroup = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  name: Schema.String.check(Schema.isMaxLength(256)),
});
export type OpenBotWhatsAppGroup = typeof OpenBotWhatsAppGroup.Type;

export const OpenBotDiscordRole = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  name: Schema.String.check(Schema.isMaxLength(128)),
});
export type OpenBotDiscordRole = typeof OpenBotDiscordRole.Type;

export const OpenBotMessagingHistoryEntry = Schema.Struct({
  id: Schema.String,
  chatId: Schema.String,
  authorId: Schema.String,
  authorName: Schema.String,
  text: Schema.String,
  sentAt: Schema.String,
  direction: Schema.Literals(["incoming", "outgoing"]),
});
export type OpenBotMessagingHistoryEntry = typeof OpenBotMessagingHistoryEntry.Type;

export const OpenBotMessagingAttachment = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  mimeType: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  dataBase64: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000_000))),
  url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
  sizeBytes: Schema.optionalKey(Schema.Number),
});
export type OpenBotMessagingAttachment = typeof OpenBotMessagingAttachment.Type;

export const OPENBOT_MESSAGING_STATUS_KEYS = [
  "working",
  "queued",
  "busy",
  "delegated",
  "stopped",
  "failed",
  "noAnswer",
] as const;
export type OpenBotMessagingStatusKey = (typeof OPENBOT_MESSAGING_STATUS_KEYS)[number];
export const OPENBOT_MESSAGING_STATUS_LIMIT = 240;

export const OpenBotMessagingStatusTexts = Schema.Struct({
  working: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  queued: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  busy: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  delegated: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  stopped: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  failed: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  noAnswer: Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
});
export type OpenBotMessagingStatusTexts = typeof OpenBotMessagingStatusTexts.Type;

export const OpenBotMessagingStatusTextsPatch = Schema.Struct({
  working: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  ),
  queued: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  ),
  busy: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT))),
  delegated: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  ),
  stopped: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  ),
  failed: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  ),
  noAnswer: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(OPENBOT_MESSAGING_STATUS_LIMIT)),
  ),
});
export type OpenBotMessagingStatusTextsPatch = typeof OpenBotMessagingStatusTextsPatch.Type;

export const OPENBOT_WHATSAPP_FAILURE_NOTICE_LANGUAGES = [
  "system",
  "en",
  "ar",
  "de",
  "es",
  "fr",
  "he",
  "it",
  "ja",
  "ko",
  "nl",
  "pl",
  "pt",
  "ru",
  "th",
  "tr",
  "zh",
  "zh-Hant",
] as const;
export const OpenBotWhatsAppFailureNoticeLanguage = Schema.Literals(
  OPENBOT_WHATSAPP_FAILURE_NOTICE_LANGUAGES,
);
export type OpenBotWhatsAppFailureNoticeLanguage = typeof OpenBotWhatsAppFailureNoticeLanguage.Type;

export function normalizeOpenBotWhatsAppFailureNoticeLanguage(
  value: string | undefined | null,
): OpenBotWhatsAppFailureNoticeLanguage {
  const trimmed = value?.trim() ?? "";
  return (OPENBOT_WHATSAPP_FAILURE_NOTICE_LANGUAGES as readonly string[]).includes(trimmed)
    ? (trimmed as OpenBotWhatsAppFailureNoticeLanguage)
    : "system";
}

export const OpenBotWhatsAppFailureNotices = Schema.Struct({
  privateGroups: Schema.Boolean,
  language: OpenBotWhatsAppFailureNoticeLanguage,
});
export type OpenBotWhatsAppFailureNotices = typeof OpenBotWhatsAppFailureNotices.Type;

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
  discordGuildId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  discordAllowedRoles: Schema.optionalKey(Schema.Array(OpenBotDiscordRole)),
  socketModeEnabled: Schema.optionalKey(Schema.Boolean),
  socketModeStatus: Schema.optionalKey(OpenBotMessagingLiveStatus),
  whatsappMode: Schema.optionalKey(OpenBotWhatsAppMode),
  whatsappQr: Schema.optionalKey(Schema.NullOr(Schema.String)),
  whatsappPairingCode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  whatsappStatus: Schema.optionalKey(OpenBotMessagingLiveStatus),
  whatsappPhoneNumber: Schema.optionalKey(Schema.NullOr(Schema.String)),
  whatsappOwnNumber: Schema.optionalKey(Schema.Boolean),
  whatsappAllowedSenders: Schema.optionalKey(Schema.Array(OpenBotWhatsAppSender)),
  whatsappPendingRequests: Schema.optionalKey(Schema.Array(OpenBotWhatsAppPairingRequest)),
  whatsappAgentStatus: Schema.optionalKey(OpenBotMessagingLiveStatus),
  whatsappAgentOwnerId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  whatsappFailureNotices: Schema.optionalKey(OpenBotWhatsAppFailureNotices),
  locale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
  statusTexts: Schema.optionalKey(OpenBotMessagingStatusTexts),
  everyMessage: Schema.optionalKey(Schema.Boolean),
  readOnly: Schema.optionalKey(Schema.Boolean),
  statusReactions: Schema.optionalKey(Schema.Boolean),
  workingMessage: Schema.optionalKey(Schema.Boolean),
  twoWayAutoReply: Schema.optionalKey(Schema.Boolean),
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
    discordGuildId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    discordAllowedRoles: Schema.optionalKey(
      Schema.Array(OpenBotDiscordRole).check(Schema.isMaxLength(50)),
    ),
    signingSecret: Schema.optionalKey(Schema.String),
    phoneNumberId: Schema.optionalKey(Schema.String),
    verifyToken: Schema.optionalKey(Schema.String),
    whatsappMode: Schema.optionalKey(OpenBotWhatsAppMode),
    whatsappOwnNumber: Schema.optionalKey(Schema.Boolean),
    everyMessage: Schema.optionalKey(Schema.Boolean),
    readOnly: Schema.optionalKey(Schema.Boolean),
    statusReactions: Schema.optionalKey(Schema.Boolean),
    workingMessage: Schema.optionalKey(Schema.Boolean),
    locale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
    statusTexts: Schema.optionalKey(OpenBotMessagingStatusTextsPatch),
    whatsappFailureNotices: Schema.optionalKey(OpenBotWhatsAppFailureNotices),
    replaceWorkspaceId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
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
    discordGuildId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    discordAllowedRoles: Schema.optionalKey(
      Schema.Array(OpenBotDiscordRole).check(Schema.isMaxLength(50)),
    ),
    signingSecret: Schema.optionalKey(Schema.NullOr(Schema.String)),
    phoneNumberId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    verifyToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
    whatsappMode: Schema.optionalKey(OpenBotWhatsAppMode),
    whatsappOwnNumber: Schema.optionalKey(Schema.Boolean),
    everyMessage: Schema.optionalKey(Schema.Boolean),
    readOnly: Schema.optionalKey(Schema.Boolean),
    statusReactions: Schema.optionalKey(Schema.Boolean),
    workingMessage: Schema.optionalKey(Schema.Boolean),
    locale: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(32)))),
    statusTexts: Schema.optionalKey(OpenBotMessagingStatusTextsPatch),
    whatsappFailureNotices: Schema.optionalKey(OpenBotWhatsAppFailureNotices),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    defaultChatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("disconnect", {
    id: Id,
  }),
  Schema.TaggedStruct("reconnect", {
    id: Id,
  }),
  Schema.TaggedStruct("whatsappStartPairing", {
    connectionId: Id,
    phoneNumber: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  }),
  Schema.TaggedStruct("whatsappStopPairing", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("whatsappAnswerRequest", {
    connectionId: Id,
    code: Schema.NonEmptyString.check(Schema.isMaxLength(16)),
    approve: Schema.Boolean,
  }),
  Schema.TaggedStruct("whatsappAddSender", {
    connectionId: Id,
    sender: OpenBotWhatsAppSender,
  }),
  Schema.TaggedStruct("whatsappRemoveSender", {
    connectionId: Id,
    senderId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.TaggedStruct("whatsappSetSenderReadOnly", {
    connectionId: Id,
    senderId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
    readOnly: Schema.Boolean,
  }),
  Schema.TaggedStruct("whatsappListGroups", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("whatsappSetGroupEveryMessage", {
    connectionId: Id,
    groupId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
    everyMessage: Schema.Boolean,
  }),
  Schema.TaggedStruct("whatsappSetOwnNumber", {
    connectionId: Id,
    ownNumber: Schema.Boolean,
  }),
  Schema.TaggedStruct("whatsappListHistory", {
    connectionId: Id,
    chatId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    limit: Schema.optionalKey(Schema.Number),
  }),
  Schema.TaggedStruct("discordGetAccess", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("discordListRoles", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("discordSetAccess", {
    connectionId: Id,
    allowedRoles: Schema.Array(OpenBotDiscordRole).check(Schema.isMaxLength(50)),
  }),
  Schema.TaggedStruct("addPlatformOrchestrator", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("setStatusTexts", {
    connectionId: Id,
    texts: OpenBotMessagingStatusTextsPatch,
  }),
  Schema.TaggedStruct("getStatusTexts", {
    connectionId: Id,
  }),
  Schema.TaggedStruct("setWhatsAppFailureNotices", {
    connectionId: Id,
    failureNotices: Schema.Struct({
      privateGroups: Schema.optionalKey(Schema.Boolean),
      language: Schema.optionalKey(OpenBotWhatsAppFailureNoticeLanguage),
    }),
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
  Schema.TaggedStruct("whatsappGroups", { groups: Schema.Array(OpenBotWhatsAppGroup) }),
  Schema.TaggedStruct("whatsappHistory", { messages: Schema.Array(OpenBotMessagingHistoryEntry) }),
  Schema.TaggedStruct("discordAccess", { allowedRoles: Schema.Array(OpenBotDiscordRole) }),
  Schema.TaggedStruct("discordRoles", { roles: Schema.Array(OpenBotDiscordRole) }),
  Schema.TaggedStruct("orchestratorAdded", {
    botId: Schema.String,
    snapshot: OpenBotMessagingSnapshot,
  }),
  Schema.TaggedStruct("statusTexts", {
    texts: OpenBotMessagingStatusTexts,
    defaults: OpenBotMessagingStatusTexts,
  }),
]);
export type OpenBotMessagingResult = typeof OpenBotMessagingResult.Type;
