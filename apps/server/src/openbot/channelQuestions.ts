import { CommandId, liveQuestionRequestIds, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { ChannelTurn } from "./ChannelThreads.ts";

export const releaseChannelQuestions = Effect.fn("ChannelThreads.releaseQuestions")(function* (
  threads: ThreadManagementService["Service"],
  turn: ChannelTurn,
) {
  const threadId = ThreadId.make(turn.threadId);
  const { runs, runtimeRequests } = yield* threads.getThreadRecords(
    threadId,
    ["runs", "runtimeRequests"],
    {
      runIds: [RunId.make(turn.turnId)],
      includeRestartContinuations: true,
      runtimeRequestStatuses: ["pending"],
    },
  );
  if (!runtimeRequests.length) return;
  // Only this delivery and its restart continuations can own a blocking question.
  const providerTurnAttemptIds = runs.flatMap((run) =>
    run.activeAttemptId === null ? [] : [run.activeAttemptId],
  );
  if (!providerTurnAttemptIds.length) return;
  const { providerTurns } = yield* threads.getThreadRecords(threadId, ["providerTurns"], {
    providerTurnAttemptIds,
  });
  for (const requestId of liveQuestionRequestIds({ runtimeRequests, providerTurns })) {
    yield* threads.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make(`openbot:release:${threadId}:${requestId}`),
      threadId,
      requestId,
      decision: "cancel",
    });
  }
});
