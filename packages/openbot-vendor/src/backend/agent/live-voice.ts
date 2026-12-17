// T3 shim for OpenBot live voice types.
import type { ConversationMessageSender } from "@openbot/contracts/ipc";

export interface LiveVoiceReply {
  readonly success: boolean;
  readonly text: string;
  readonly turnId?: string;
}

export interface LiveVoiceOwner {
  readonly memberId: string;
  readonly sender: ConversationMessageSender | undefined;
  readonly privileged: boolean;
}

interface LiveVoiceLine {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface LiveVoiceRelayed {
  readonly shown: string;
  readonly request: string;
  readonly heard: readonly LiveVoiceLine[];
}
