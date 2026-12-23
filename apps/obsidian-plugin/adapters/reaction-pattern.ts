declare const OPENBOT_REACTION_PATTERN: string;

export const RGI_EMOJI_PATTERN = new RegExp(
  typeof OPENBOT_REACTION_PATTERN === "string"
    ? OPENBOT_REACTION_PATTERN
    : "\\p{Extended_Pictographic}",
  "gu",
);
