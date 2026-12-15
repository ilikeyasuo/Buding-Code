// Only the delivery prompt dependency is needed. T3 owns the interactive session.
interface LiveVoiceLine {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface LiveVoiceRelayed {
  readonly shown: string;
  readonly request: string;
  readonly heard: readonly LiveVoiceLine[];
}
