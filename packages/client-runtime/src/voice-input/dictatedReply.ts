import type { ThreadStructure } from "../state/models.ts";

type Conversation = Pick<ThreadStructure, "runs" | "messages" | "turnItems">;

function dictatedRun(thread: Conversation, messageId: string) {
  // A steer joins an existing run. Queued inputs have a run before their turn item appears.
  const sent = thread.messages.findLast(
    (message) => message.id == messageId && message.role == "user",
  );
  let run = thread.runs.findLast(
    (candidate) => candidate.id == sent?.runId || candidate.userMessageId == messageId,
  );
  if (!run) return null;
  for (const next of thread.runs) {
    if (next.restartContinuationOfRunId == run.id || next.usageLimitContinuationOfRunId == run.id)
      run = next;
  }
  return run;
}

function spokenMessage(thread: Conversation, runId: string, progress: boolean) {
  const item = thread.turnItems.findLast(
    (entry) =>
      entry.type == "assistant_message" &&
      entry.runId == runId &&
      !entry.streaming &&
      entry.delivery != "async" &&
      (progress
        ? entry.phase == "commentary"
        : entry.phase != "commentary" && entry.phase != "partial_answer"),
  );
  if (item?.type != "assistant_message") return null;
  return (
    thread.messages.findLast(
      (message) => message.id == item.messageId && !message.streaming && message.text.trim(),
    ) ?? null
  );
}

/** No result while this message is queued or running. A terminal turn can end without an answer. */
export function dictatedBotReply(thread: Conversation, messageId: string) {
  const run = dictatedRun(thread, messageId);
  if (!run) return null;
  switch (run.status) {
    case "completed":
      return { answer: spokenMessage(thread, run.id, false) };
    case "failed":
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return { answer: null };
    default:
      return null;
  }
}

export function dictatedBotProgress(thread: Conversation, messageId: string) {
  const run = dictatedRun(thread, messageId);
  if (run?.status != "running") return null;
  const stream = thread.turnItems.findLast(
    (entry) =>
      entry.type == "assistant_message" &&
      entry.runId == run.id &&
      entry.delivery != "async" &&
      entry.streaming &&
      entry.phase != "commentary",
  );
  if (stream?.type == "assistant_message" && "text" in stream && typeof stream.text == "string") {
    return { id: stream.messageId, text: stream.text };
  }
  return spokenMessage(thread, run.id, true);
}
