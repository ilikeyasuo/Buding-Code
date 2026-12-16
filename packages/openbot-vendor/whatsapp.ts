export {
  WhatsAppRuntime,
  type WhatsAppConnectionHandle,
  type WhatsAppPolicy,
  type WhatsAppRuntimeOptions,
} from "./src/backend/messaging/whatsapp/whatsapp-runtime";
export {
  WhatsAppConnect,
  WhatsAppConnectFailed,
  type WhatsAppConnectHooks,
  type WhatsAppConnectOptions,
} from "./src/backend/messaging/whatsapp/whatsapp-connect";
export {
  maskedNumber,
  whatsAppCredentials,
  whatsAppDriver,
  whatsAppIdentity,
  type WhatsAppCredentials,
  type WhatsAppDriverOptions,
} from "./src/backend/messaging/whatsapp/whatsapp-driver";
export {
  whatsAppOrchestratorMemories,
  whatsAppOrchestratorProfile,
} from "./src/backend/messaging/whatsapp/whatsapp-orchestrator";
export {
  WHATSAPP_HISTORY_KEEP_MS,
  WhatsAppArchive,
  type WhatsAppArchiveOptions,
  type WhatsAppHistory,
} from "./src/backend/messaging/whatsapp/whatsapp-archive";
export {
  WhatsAppChatState,
  type MenuPost,
  type MessageKeyFacts,
} from "./src/backend/messaging/whatsapp/whatsapp-chats";
export {
  WHATSAPP_DIRECT_THREAD,
  freshUpsert,
  sentAt,
  userJid,
  whatsAppDedupKey,
  whatsAppInbound,
  whatsAppQuoteId,
  whatsAppThreadKey,
  type WhatsAppEvent,
  type WhatsAppIdentity,
  type WhatsAppInboundContext,
  type WhatsAppUpsertWindow,
} from "./src/backend/messaging/whatsapp/whatsapp-events";
export {
  WhatsAppSelfChatLimit,
  isOtherOpenBotPost,
} from "./src/backend/messaging/whatsapp/whatsapp-loop-guard";
export { downloadWhatsAppMedia } from "./src/backend/messaging/whatsapp/whatsapp-media";
export {
  WHATSAPP_TEXT_LIMIT,
  whatsAppChunks,
  whatsAppText,
} from "./src/backend/messaging/whatsapp/whatsapp-render";
export {
  WhatsAppPairingRequests,
  allowsContact,
  answersEveryMessage,
  isReadOnlyChat,
  lacksCountryCode,
  senderDecision,
  whatsAppNumberForms,
  type SenderDecision,
  type SenderFacts,
  type WhatsAppSenderRules,
} from "./src/backend/messaging/whatsapp/whatsapp-senders";
export {
  MESSAGE_ACK,
  NODE_HANDLING,
  WhatsAppSession,
  backoffDelay,
  closeDecision,
  type CloseDecision,
  type WhatsAppAck,
  type WhatsAppSessionOptions,
  type WhatsAppSessionState,
  type WhatsAppSocket,
  type WhatsAppSocketFactory,
} from "./src/backend/messaging/whatsapp/whatsapp-session";
export {
  WhatsAppTransport,
  type WhatsAppTransportOptions,
} from "./src/backend/messaging/whatsapp/whatsapp-transport";
export {
  WHATSAPP_AGENT_CREDENTIAL,
  WhatsAppAgentRuntime,
  whatsAppAgentDriver,
  whatsAppAgentWorkspaceId,
  type WhatsAppAgentDriverOptions,
  type WhatsAppAgentRuntimeOptions,
  type WhatsAppAgentStatePatch,
} from "./src/backend/messaging/whatsapp-agent/whatsapp-agent-driver";
export {
  WHATSAPP_AGENT_LIMITS,
  WhatsAppAgentApi,
  WhatsAppAgentApiError,
  type WhatsAppAgentApiOptions,
  type WhatsAppAgentMediaPayload,
  type WhatsAppAgentMessage,
  type WhatsAppAgentOutbound,
  type WhatsAppAgentUpdates,
} from "./src/backend/messaging/whatsapp-agent/whatsapp-agent-api";
export {
  MessagingStore,
  type MessagingAllowedRole,
  type MessagingAllowedSender,
  type MessagingConnectionRecord,
  type MessagingLink,
  type MessagingLinkInput,
  type MessagingPing,
  type MessagingPingInput,
} from "./src/backend/messaging/messaging-store";
export {
  MessagingHistoryStore,
  matchesHistoryFilter,
  type AuthoredEntry,
  type ThreadedEntry,
} from "./src/backend/messaging/messaging-history-store";
export {
  CANCEL_TEXT,
  MessagingAdapterError,
  MessagingConnectionError,
  WhatsAppAnswerPartlySent,
  WhatsAppPostNeedsConfirmation,
  WhatsAppPostUnconfirmed,
  WhatsAppRefusedError,
  chatFailureReason,
  type ConnectionIdentity,
  type ContextEntry,
  type HistoryFilter,
  type InboundAction,
  type InboundFile,
  type InboundMessage,
  type MessageBody,
  type MessageTarget,
  type MessagingAdapter,
  type MessagingDriver,
  type MessagingDriverOptions,
  type MessagingPlace,
  type MessagingPlaces,
  type MessagingTransport,
  type RecentMessages,
  type StatusReaction,
  type TransportSink,
} from "./src/backend/messaging/messaging-types";
export {
  MessagingOperationFailed,
  type MessagingCredentials,
} from "./src/backend/messaging/messaging-service";
export type { MessagingAnswerFile } from "./src/backend/messaging/messaging-threads";
export {
  WhatsAppAuthStore,
  WhatsAppStoreLocked,
  WhatsAppStoreUnreadable,
  newStoreKey,
  type InboxEntry,
  type PostRecord,
  type WhatsAppAuthStoreOptions,
} from "./packages/whatsapp/src/auth-store";
export { makeOpenBotSignalRepository } from "./packages/whatsapp/src/signal-repository";
export {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  isJidGroup,
  jidNormalizedUser,
  makeWASocket,
  type SocketConfig,
  type UserFacingSocketConfig,
  type WAMessage,
  type WASocket,
  type WAVersion,
} from "./packages/whatsapp/vendor/baileys/src/index";
export * from "./packages/contracts/src/ipc-messaging";
