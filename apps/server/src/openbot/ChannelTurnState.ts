import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { channelFailure, type ChannelService } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import type { TurnEnd } from "./ChannelThreads.ts";
import { narrationId } from "./conversationSnapshot.ts";

interface TurnState {
  pending?: { readonly id: string; readonly ordinal: number };
  readonly results: Set<string>;
  acted: boolean;
  answered: boolean;
  quiet: boolean;
  failure?: string;
}

const channelResult = /(?:^|[._])channel_result$/u;

const noteStep = (item: OrchestrationV2TurnItem) => {
  switch (item.type) {
    case "command_execution":
    case "file_change":
    case "web_search":
    case "file_search":
      return "other";
    case "dynamic_tool": {
      const name = item.toolName;
      if (!name) return null;
      if (name == "execute") {
        if (!Predicate.isObject(item.input) || typeof item.input.code != "string") return null;
        return /\bchannel_result\s*\(|["'`]openbot\.channel_result["'`]/u.test(item.input.code)
          ? "result"
          : "other";
      }
      if (/(?:^|[._])(?:tool_call|use_tool)$/u.test(name)) {
        if (!Predicate.isObject(item.input)) return null;
        for (const key of ["name", "tool", "tool_name"]) {
          const called = item.input[key];
          if (typeof called == "string") return channelResult.test(called) ? "result" : "other";
        }
        return null;
      }
      return channelResult.test(name) ? "result" : "other";
    }
    default:
      return null;
  }
};

export class ChannelTurnState {
  readonly #running = new Map<string, TurnState>();
  readonly #ended = new Map<string, TurnState>();

  #start(turnId: string): TurnState {
    let state = this.#running.get(turnId);
    if (!state) {
      state = { quiet: false, acted: false, answered: false, results: new Set() };
      this.#running.set(turnId, state);
    }
    return state;
  }

  observe(turnId: string, item: OrchestrationV2TurnItem): void {
    if (item.type == "assistant_message") {
      if (item.phase == "commentary") {
        const state = this.#start(turnId);
        if (!item.streaming && item.text.trim()) {
          state.pending = { id: narrationId(item.messageId), ordinal: item.ordinal };
        }
        return;
      }
      if (!item.streaming && item.text.trim()) {
        this.#start(turnId).answered = true;
      }
      return;
    }
    const step = noteStep(item);
    if (step === null) return;
    const state = this.#start(turnId);
    state.acted = true;
    // Completion of an already open tool does not tell us what follows the narration.
    if (!state.pending || item.ordinal <= state.pending.ordinal) return;
    if (step == "result") state.results.add(state.pending.id);
    delete state.pending;
  }

  readonly channelNote = (turnId: string, messageId: string) => {
    const running = this.#running.get(turnId);
    if ((running ?? this.#ended.get(turnId))?.results.has(messageId)) return "result" as const;
    if (!running) return null;
    return running.pending?.id == messageId ? ("pending" as const) : ("running" as const);
  };

  readonly quietTurn = (turnId: string): boolean =>
    (this.#running.get(turnId) ?? this.#ended.get(turnId))?.quiet == true;

  /** True when the turn produced no final reply, tool action, or routine outcome. */
  readonly gaveNoReplyBeforeAction = (turnId: string): boolean => {
    const state = this.#running.get(turnId) ?? this.#ended.get(turnId);
    if (!state) return true;
    return !state.answered && !state.acted && !state.quiet && state.failure === undefined;
  };

  /** Checks whether a completed channel turn is eligible for OpenBot's automatic empty-answer retry. */
  shouldRetryEmptyTurn(
    turnId: string,
    status: TurnEnd["status"],
    messages: ReadonlyArray<{
      readonly turnId?: string | undefined;
      readonly streaming?: boolean | undefined;
      readonly phase?: string | undefined;
      readonly text: string;
    }>,
  ): boolean {
    if (status !== "completed" || !this.gaveNoReplyBeforeAction(turnId)) return false;
    return !messages.some(
      (message) =>
        message.turnId === turnId &&
        !message.streaming &&
        message.phase !== "commentary" &&
        message.text.trim().length > 0,
    );
  }

  readonly routineOutcome = Effect.fn("ChannelTurnState.routineOutcome")(function* (
    this: ChannelTurnState,
    service: ChannelService,
    channelId: string,
    agentId: string,
    turnId: string,
    reason: string | undefined,
  ) {
    const run = yield* service.routineRunPart(channelId, agentId, turnId);
    if (!run) return yield* channelFailure("Use this tool only in a routine run.");
    if (run.part == "member") {
      return yield* channelFailure(
        reason === undefined
          ? "In a channel routine run, only the owner of the request can end the run with nothing to report. Give your result as usual."
          : "In a channel routine run, only the owner of the request can end the run as failed. Say in your result that the task could not be done, and why.",
      );
    }
    return this.recordOutcome(turnId, run.quiet, reason);
  });

  hasRoutineOutcome(turnId: string) {
    const state = this.#running.get(turnId);
    return state?.quiet || state?.failure != null;
  }

  recordOutcome(turnId: string, quiet: boolean, reason?: string) {
    const state = this.#start(turnId);
    if (reason !== undefined) {
      state.failure = reason;
      state.quiet = false;
      return { status: "failed", note: "This run ends as failed. Give your answer as usual." };
    }
    state.quiet = quiet && state.failure === undefined;
    return state.quiet
      ? {
          status: "quiet",
          note: "This turn ends without a message or a notification. End your turn now.",
        }
      : { status: "shown", note: "Someone waits for this answer. Report the result as usual." };
  }

  steer(turnId: string): void {
    const state = this.#running.get(turnId);
    if (state) state.quiet = false;
  }

  finish(turnId: string, status: TurnEnd["status"]): string | undefined {
    const state = this.#running.get(turnId);
    if (!state) return;
    this.#running.delete(turnId);
    if (status != "completed") state.quiet = false;
    // The final snapshot and late channel events still need the completed turn's classifications.
    if (state.quiet || state.results.size || state.acted || state.answered) {
      this.#ended.set(turnId, state);
      if (this.#ended.size > 256) {
        const oldest = this.#ended.keys().next().value;
        if (oldest !== undefined) this.#ended.delete(oldest);
      }
    }
    return status == "completed" ? state.failure : undefined;
  }
}
