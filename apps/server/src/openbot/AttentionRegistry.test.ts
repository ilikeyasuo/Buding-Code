import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  AGENT_RUNTIME_ATTENTION_LIMIT,
  isForbiddenAttentionAnswer,
  isInactiveAttentionRequest,
  makeAttentionRegistry,
  type AttentionEntry,
} from "./AttentionRegistry.ts";

describe("AttentionRegistry", () => {
  it.effect(
    "aggregates direct and adapter sources, enforces permissions, and rejects double/inactive resolution",
    () =>
      Effect.gen(function* () {
        const registry = yield* makeAttentionRegistry();
        const resolvedAnswers: Array<{ id: string; answer: unknown }> = [];

        yield* registry.register({
          requestId: "req-owner",
          source: "vault",
          kind: "approval",
          agentId: "bot-1",
          threadId: "thread-1",
          turnId: "turn-1",
          title: "Fill card",
          summary: "Visa ending 4242",
          permission: "owner",
          requiresOpenBot: true,
          resolve: (answer) =>
            Effect.sync(() => {
              resolvedAnswers.push({ id: "req-owner", answer });
            }),
        });

        const externalPending: AttentionEntry[] = [
          {
            requestId: "req-email",
            source: "email",
            kind: "approval",
            agentId: "bot-1",
            threadId: null,
            turnId: null,
            title: "Send email",
            summary: "team@example.com",
            createdAt: "2026-06-01T10:00:00.000Z",
            permission: "privileged",
          },
        ];
        registry.attachSource({
          source: "email",
          listPending: () => externalPending,
          resolve: (requestId, answer) =>
            Effect.sync(() => {
              const idx = externalPending.findIndex((entry) => entry.requestId === requestId);
              if (idx >= 0) externalPending.splice(idx, 1);
              resolvedAnswers.push({ id: requestId, answer });
            }),
        });

        expect(registry.pendingForAgent("bot-1").map((e) => e.requestId)).toEqual([
          "req-owner",
          "req-email",
        ]);
        expect(registry.waitsFor("bot-1")).toEqual(["approval"]);

        // Non-owner cannot answer owner-only vault approval.
        const forbiddenExit = yield* Effect.exit(
          registry.resolve("req-owner", { approved: true }, { owner: false, canAdminister: true }),
        );
        expect(Exit.isFailure(forbiddenExit)).toBe(true);
        if (Exit.isFailure(forbiddenExit)) {
          const failure = forbiddenExit.cause.reasons[0];
          expect(failure?._tag === "Fail" && isForbiddenAttentionAnswer(failure.error)).toBe(true);
        }

        // Local responder cannot answer a requiresOpenBot request.
        const localExit = yield* Effect.exit(
          registry.resolve("req-owner", { approved: true }, { local: true, owner: true }),
        );
        expect(Exit.isFailure(localExit)).toBe(true);
        if (Exit.isFailure(localExit)) {
          const failure = localExit.cause.reasons[0];
          expect(failure?._tag === "Fail" && isInactiveAttentionRequest(failure.error)).toBe(true);
        }

        // Owner resolution succeeds once; second resolution fails with InactiveAttentionRequest.
        yield* registry.resolve("req-owner", { approved: true }, { owner: true });
        expect(resolvedAnswers).toContainEqual({ id: "req-owner", answer: { approved: true } });

        const secondExit = yield* Effect.exit(
          registry.resolve("req-owner", { approved: true }, { owner: true }),
        );
        expect(Exit.isFailure(secondExit)).toBe(true);
        if (Exit.isFailure(secondExit)) {
          const failure = secondExit.cause.reasons[0];
          expect(failure?._tag === "Fail" && isInactiveAttentionRequest(failure.error)).toBe(true);
        }

        // Resolving external adapter request delegates to adapter.
        yield* registry.resolve("req-email", { decision: "send" }, { privileged: true });
        expect(registry.hasAttentionFor("bot-1")).toBe(false);
      }),
  );

  it.effect(
    "caps runtimeAttention at AGENT_RUNTIME_ATTENTION_LIMIT and builds deduplicated attention queue",
    () =>
      Effect.gen(function* () {
        const registry = yield* makeAttentionRegistry();
        for (let i = 1; i <= AGENT_RUNTIME_ATTENTION_LIMIT + 2; i += 1) {
          yield* registry.register({
            requestId: `p-${i}`,
            source: "ask-ui",
            kind: "prompt",
            agentId: "bot-1",
            threadId: i === 1 ? "task-thread-1" : "main-thread",
            turnId: `turn-${i}`,
            title: `Question ${i}`,
            summary: `Details ${i}`,
          });
        }

        const runtime = registry.runtimeAttention();
        expect(runtime.attentionComplete).toBe(false);
        expect(runtime.pendingPrompts).toHaveLength(AGENT_RUNTIME_ATTENTION_LIMIT);

        const queue = registry.buildQueue({
          agents: [{ id: "bot-1", threadId: "main-thread" }],
          tasks: () => [
            {
              id: "task-1",
              agentId: "bot-1",
              threadId: "task-thread-1",
              title: "Waiting task",
              state: "idle",
              outcome: "completed",
              updatedAt: "2026-06-01T12:00:00.000Z",
            },
            {
              id: "task-2",
              agentId: "bot-1",
              threadId: "task-thread-2",
              title: "Finished unread task",
              state: "idle",
              outcome: "failed",
              error: "Build failed",
              updatedAt: "2026-06-01T11:00:00.000Z",
            },
          ],
          unread: () => true,
          latestReply: () => null,
        });

        // task-1 is suppressed from completed threads because it already has an active wait.
        expect(queue.some((item) => item.id === "thread:task-1")).toBe(false);
        expect(queue.some((item) => item.id === "thread:task-2" && item.kind === "failed")).toBe(
          true,
        );
      }),
  );
});
