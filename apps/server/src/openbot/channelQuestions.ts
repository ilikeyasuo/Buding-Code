import { channelFailure, type LocalAttentionRequest } from "@t3tools/openbot-vendor";
import { CommandId, RunId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { liveQuestionRequestIds } from "@t3tools/contracts/orchestrationV2";
import type { PreviewTakeover } from "@t3tools/contracts/preview";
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

/** Resolve the live cards again on every answer. Only the owning project's provider can consume one. */
export const readLocalAttention = Effect.fn("ChannelThreads.readLocalAttention")(function* (
  threads: ThreadManagementService["Service"],
  projectId: ProjectId,
  takeovers: ReadonlyArray<Pick<PreviewTakeover, "threadId" | "requestId">>,
) {
  const result: LocalAttentionRequest[] = [];
  for (const { threadId, requestId } of takeovers) {
    const thread = yield* threads.getThreadShell(threadId);
    if (thread?.projectId == projectId && thread.deletedAt == null && thread.archivedAt == null) {
      result.push({ kind: "takeover", threadId, id: requestId });
    }
  }
  const candidates = yield* threads.listProjectThreads({
    projectId,
    includeSubagents: false,
    awaitingInput: true,
  });
  for (const { id: threadId } of candidates) {
    const { thread, runtimeRequests, turnItems } = yield* threads.getThreadRecords(
      threadId,
      ["runtimeRequests", "turnItems"],
      {
        runtimeRequestStatuses: ["pending"],
        turnItemTypes: ["approval_request", "user_input_request", "secret_request"],
        turnItemStatuses: ["waiting", "pending", "running"],
      },
    );
    if (thread.projectId != projectId || thread.deletedAt != null || thread.archivedAt != null)
      continue;
    const pending = new Map(runtimeRequests.map((request) => [request.id, request]));
    for (const item of turnItems) {
      if (item.type == "secret_request" && item.secretStatus == "pending") {
        result.push({ kind: "secret", threadId, id: item.id });
        continue;
      }
      if (item.type != "user_input_request" && item.type != "approval_request") continue;
      const request = pending.get(item.requestId);
      if (
        !request ||
        request.status != "pending" ||
        request.responseCapability.type == "not_resumable"
      )
        continue;
      const respond = (
        input: { decision: "accept" | "decline" } | { answers: Record<string, string | string[]> },
      ) =>
        threads
          .dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(`openbot:automation:${threadId}:${request.id}`),
            threadId,
            requestId: request.id,
            ...input,
          })
          .pipe(Effect.asVoid, Effect.mapError(channelFailure));
      if (item.type == "user_input_request" && request.kind == "user_input") {
        result.push({
          kind: "prompt",
          threadId,
          id: item.requestId,
          questions: item.questions.map(({ id, header, question, options }) => ({
            id,
            header,
            question,
            isSecret: false,
            options: options.length
              ? options.map(({ label, description }) => ({ label, description }))
              : null,
          })),
          answer: (answers) => {
            const entries = item.questions.flatMap((question) => {
              if (!Object.hasOwn(answers, question.id)) return [];
              const values = answers[question.id]!.map((label) => {
                const option = question.options.find((choice) => choice.label == label);
                return option?.value ?? label;
              });
              return [[question.id, question.multiSelect ? values : values.join("\n")] as const];
            });
            return respond({ answers: Object.fromEntries(entries) });
          },
        });
      } else if (
        item.type == "approval_request" &&
        item.requestKind == request.kind &&
        item.runId
      ) {
        const command = item.requestKind == "command";
        result.push({
          kind: "approval",
          threadId,
          id: item.requestId,
          approval: {
            turnId: item.runId,
            kind: command
              ? "command"
              : item.requestKind == "file-change"
                ? "file-change"
                : "permissions",
            command: command && item.prompt != null ? item.prompt : null,
            reason: item.reason ?? null,
            cwd: null,
            grantRoot: null,
            permissions: null,
          },
          respond: (decision) => respond({ decision }),
        });
      }
    }
  }
  return result;
});
