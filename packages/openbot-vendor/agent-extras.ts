export {
  AgentEmailTools,
  EMAIL_AUTO_SEND_AFTER_MS,
  EMAIL_SEND_ACTION_ID,
  EMAIL_SEND_ALWAYS_ACTION_ID,
  EMAIL_TOOL_DEFINITIONS,
  EMAIL_TOOL_NAMES,
  emailSendCardSpec,
  type AgentEmail,
  type AgentEmailFailure,
  type EmailSendCard,
  type EmailToolContext,
} from "./src/backend/agent/email-tool";
export {
  BackgroundCompaction,
  type BackgroundCompactionUsage,
} from "./src/backend/agent/background-compaction";
export {
  backgroundCompactionControl,
  createBackgroundCompactionPreferenceStore,
  type BackgroundCompactionControl,
} from "./src/main/background-compaction-preference-store";
export { PromptSuggestions } from "./src/backend/agent/prompt-suggestions";
export {
  createPromptSuggestionsPreferenceStore,
  promptSuggestionsControl,
  type PromptSuggestionsControl,
} from "./src/main/prompt-suggestions-preference-store";
export { automaticApiReference, referenceBlock } from "./src/backend/agent/api-reference";
