import type {
  OpenBotSideQuestionInput,
  OpenBotSideQuestionTurn,
} from "@t3tools/contracts/openbotRuntime";

export const SIDE_QUESTION_CHAT_MESSAGES = 60;
export const SIDE_QUESTION_TEXT_LIMIT = 16_000;
const MESSAGE_CHARACTERS = 4_000;
const CHAT_CHARACTERS = 60_000;
const EARLIER_CHARACTERS = 60_000;

export interface SideQuestionMessage {
  readonly author: "user" | "assistant" | "agent" | "system";
  readonly senderName?: string | null;
  readonly senderAgentId?: string | null;
  readonly text: string;
  readonly itemType?: string | null;
}

export interface SideQuestionAgentProfile {
  readonly name: string;
  readonly title: string;
  readonly description?: string;
}

const IGNORED_ITEM_TYPES = new Set([
  "commentary",
  "question_prompt",
  "agent_attachment",
  "agent_welcome",
  "channel_resume",
  "conversation_plan",
  "conversation_subagents",
  "routine_quiet_answer",
]);

const tagSafe = (text: string): string => text.replace(/<\//gu, "<\\/");

function promptJson(value: unknown): string {
  return tagSafe(JSON.stringify(value));
}

function isIncludedMessage(message: SideQuestionMessage): boolean {
  if (message.author !== "user" && message.author !== "assistant" && message.author !== "agent") {
    return false;
  }
  if (message.text.trim().length === 0) return false;
  if (message.itemType) {
    if (IGNORED_ITEM_TYPES.has(message.itemType)) return false;
    if (message.itemType.startsWith("chat_visual:")) return false;
  }
  return true;
}

export function chatTranscript(
  agent: Pick<SideQuestionAgentProfile, "name">,
  messages: readonly SideQuestionMessage[],
  budget = CHAT_CHARACTERS,
): Array<{ readonly from: string; readonly text: string }> {
  const entries: Array<{ readonly from: string; readonly text: string }> = [];
  let characters = 0;
  for (const message of [...messages].filter(isIncludedMessage).reverse()) {
    const text = message.text.slice(0, MESSAGE_CHARACTERS);
    if (characters + text.length > budget) break;
    characters += text.length;
    const from =
      message.author === "user"
        ? message.senderName?.trim() || "User"
        : message.senderAgentId
          ? "Another agent"
          : agent.name;
    entries.push({ from, text });
  }
  return entries.reverse();
}

function earlierTurns(turns: readonly OpenBotSideQuestionTurn[]): OpenBotSideQuestionTurn[] {
  const kept: OpenBotSideQuestionTurn[] = [];
  let characters = 0;
  for (const turn of [...turns].reverse()) {
    const question = turn.question.slice(0, MESSAGE_CHARACTERS);
    const answer = turn.answer.slice(0, MESSAGE_CHARACTERS);
    if (characters + question.length + answer.length > EARLIER_CHARACTERS) break;
    characters += question.length + answer.length;
    kept.push({ question, answer });
  }
  return kept.reverse();
}

export function sideQuestionPrompt(
  agent: SideQuestionAgentProfile,
  messages: readonly SideQuestionMessage[],
  input: Pick<OpenBotSideQuestionInput, "question" | "earlier">,
  instructionsText?: string | null,
): string {
  const earlier = earlierTurns(input.earlier ?? []);
  const roleLine = agent.title.trim() ? `${agent.name} (${agent.title.trim()})` : agent.name;
  return [
    `You are ${roleLine} answering a quick ephemeral side question about the current chat. You have no tools here and this reply is not saved to the main conversation thread. Answer directly, concisely, and accurately from the context provided.`,
    "<agent_profile>",
    promptJson({
      name: agent.name,
      title: agent.title.trim() || "General assistant",
      description: agent.description?.trim() || "No additional description configured.",
    }),
    "</agent_profile>",
    ...(instructionsText && instructionsText.trim().length > 0
      ? ["<instructions>", tagSafe(instructionsText.trim().slice(0, 8_000)), "</instructions>"]
      : []),
    "<chat>",
    promptJson(chatTranscript(agent, messages.slice(-SIDE_QUESTION_CHAT_MESSAGES))),
    "</chat>",
    ...(earlier.length > 0
      ? ["<earlier_side_questions>", promptJson(earlier), "</earlier_side_questions>"]
      : []),
    "<side_question>",
    promptJson(input.question),
    "</side_question>",
  ].join("\n");
}
