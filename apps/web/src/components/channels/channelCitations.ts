import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

export {
  channelMessageCopyText,
  serializeChannelCitations,
} from "@t3tools/shared/openbotChannelCitations";

const CHANNEL_CITATION_THREAD_PREFIX = "openbot-channel:";

export function channelCitationThreadId(channelId: string): ThreadId {
  return ThreadId.make(`${CHANNEL_CITATION_THREAD_PREFIX}${channelId}`);
}

export function isChannelCitation(
  citation: AssistantCitation,
  environmentId: EnvironmentId,
  channelId: string,
): boolean {
  return (
    citation.environmentId === environmentId &&
    citation.threadId === channelCitationThreadId(channelId)
  );
}
