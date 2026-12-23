const QUIET_STEER_REFUSAL_MESSAGES: ReadonlySet<string> = new Set([
  "error.backend.steerQueuedOnly",
  "error.backend.steerRoutineRun",
  "error.backend.steerTurnChanged",
  "Only queued messages can be steered.",
  "Only queued messages can be steered into an active turn.",
  "A routine is running now. Your message stays in the queue and starts after the routine.",
  "The active turn changed before this message could be steered.",
]);

function extractErrorMessage(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (error instanceof Error) return error.message.trim();
  if (error !== null && typeof error === "object") {
    if ("message" in error && typeof error.message === "string") {
      return error.message.trim();
    }
    if ("cause" in error) {
      return extractErrorMessage(error.cause);
    }
  }
  return "";
}

export function isQuietSteerRefusal(error: unknown): boolean {
  const message = extractErrorMessage(error);
  if (!message) return false;
  if (QUIET_STEER_REFUSAL_MESSAGES.has(message)) return true;
  for (const candidate of QUIET_STEER_REFUSAL_MESSAGES) {
    if (message.includes(candidate)) return true;
  }
  return false;
}
