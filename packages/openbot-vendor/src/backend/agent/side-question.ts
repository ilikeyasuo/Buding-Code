// Only the original transcript helpers are needed outside OpenBot's side-question service.
const CHAT_VISUAL_ITEM_TYPE_PREFIX = "visual-reply:";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_WELCOME_ITEM_TYPE,
  type AgentSummary,
  CHANNEL_RESUME_ITEM_TYPE,
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationMessage,
  ROUTINE_QUIET_ANSWER_ITEM_TYPE,
} from "@openbot/contracts/ipc";
const MESSAGE_CHARACTERS = INPUT_LIMITS.sideQuestionEarlierText;
const CHAT_CHARACTERS = 60_000;


function tagSafe(json: string): string {
  return json.replaceAll("<", "\\u003c");
}

export function promptJson(value: unknown): string {
  return tagSafe(JSON.stringify(value));
}

function chatMessage(message: ConversationMessage): boolean {
  return (
    (message.author === "user" || message.author === "assistant" || message.author === "agent") &&
    message.text.trim().length > 0 &&
    message.itemType !== "commentary" &&
    message.itemType !== "question_prompt" &&
    message.itemType !== "agent_attachment" &&
    message.itemType !== AGENT_WELCOME_ITEM_TYPE &&
    message.itemType !== CHANNEL_RESUME_ITEM_TYPE &&
    !message.itemType?.startsWith(CHAT_VISUAL_ITEM_TYPE_PREFIX) &&
    message.itemType !== CONVERSATION_PLAN_ITEM_TYPE &&
    message.itemType !== CONVERSATION_SUBAGENTS_ITEM_TYPE &&
    message.itemType !== ROUTINE_QUIET_ANSWER_ITEM_TYPE
  );
}

export function chatTranscript(
  agent: Pick<AgentSummary, "name">,
  messages: readonly ConversationMessage[],
  budget = CHAT_CHARACTERS,
) {
  const entries: { from: string; text: string }[] = [];
  let characters = 0;
  for (const message of [...messages].filter(chatMessage).reverse()) {
    const text = message.text.slice(0, MESSAGE_CHARACTERS);
    if (characters + text.length > budget) break;
    characters += text.length;
    const from =
      message.author === "user"
        ? (message.senderMember?.name ?? "User")
        : message.senderAgentId
          ? "Another agent"
          : agent.name;
    entries.push({ from, text });
  }
  return entries.reverse();
}
