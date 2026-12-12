// Only the standalone tag codec is safe to load on clients. The vendor entry point opens SQLite.
export {
  expandChatTagReferences,
  leadingAddress,
  serializeChatTagReference,
} from "../../openbot-vendor/packages/contracts/src/chat-tag-references.ts";
