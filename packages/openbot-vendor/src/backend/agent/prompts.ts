// Only the delivery prompt dependency is needed. T3 owns the interactive session.
export function closedQuestionsNote(titles: readonly string[]): string {
  return [
    "A question that you asked earlier in this chat closed with no answer, and the user cannot select it any more:",
    ...titles.map((title) => `- ${title || "(question)"}`),
    "Do not tell the user to use that card. If the message below answers it, use that answer. Otherwise, ask again only if you still need the answer.",
  ].join("\n");
}
