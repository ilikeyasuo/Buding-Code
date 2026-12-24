import type {
  OpenBotChannelStepStatus,
  OpenBotChannelWorkStep,
} from "@t3tools/contracts/openbotChannels";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { collectToolFilePaths, dynamicToolTitle } from "@t3tools/shared/toolActivity";
import { channelFailure, type ChannelService } from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import type { TurnEnd } from "./ChannelThreads.ts";
import { narrationId } from "./conversationSnapshot.ts";

const MAX_STEPS_PER_TURN = 50;
const MAX_CHANNEL_STEPS = 80;
const MAX_LABEL_CHARS = 120;
const MAX_ERROR_CHARS = 400;

interface TurnState {
  channelId?: string;
  agentId?: string;
  pending?: { readonly id: string; readonly ordinal: number };
  readonly results: Set<string>;
  readonly steps: Map<string, OpenBotChannelWorkStep>;
  acted: boolean;
  answered: boolean;
  quiet: boolean;
  failure?: string;
}

const channelResult = /(?:^|[._])channel_result$/u;

const trimmed = (value: string | null | undefined): string | undefined => {
  if (typeof value !== "string") return undefined;
  const next = value.trim();
  return next.length > 0 ? next : undefined;
};

const truncateLabel = (value: string, max = MAX_LABEL_CHARS): string => {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
};

const firstNonEmptyLine = (value: string | null | undefined): string | undefined => {
  if (typeof value !== "string") return undefined;
  for (const raw of value.split(/\r?\n/u)) {
    const next = raw.trim();
    if (next.length > 0) return next;
  }
  return undefined;
};

const extractReasoningLabel = (value: string | null | undefined): string | undefined => {
  if (typeof value !== "string") return undefined;
  for (const raw of value.split(/\r?\n/u)) {
    const cleaned = raw
      .trim()
      .replace(/^(?:#+\s*|>\s*|[-*+]\s+)/u, "")
      .replace(/^\*+|\*+$/gu, "")
      .replace(/^_+|_+$/gu, "")
      .trim();
    if (cleaned.length > 0) return truncateLabel(cleaned);
  }
  return undefined;
};

const tailText = (value: string | null | undefined, max = MAX_ERROR_CHARS): string | undefined => {
  const next = trimmed(value);
  if (next === undefined) return undefined;
  if (next.length <= max) return next;
  return `…${next.slice(-(max - 1)).trimStart()}`;
};

const pathBasename = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  return value.split(/[\\/]/u).findLast((part) => part.length > 0 && part !== ".");
};

const toIsoTimestamp = (value: unknown): string | undefined => {
  if (DateTime.isDateTime(value)) return DateTime.formatIso(value);
  if (typeof value === "string" && value.trim().length > 0) return value;
  return undefined;
};

const initialTimestamp = (item: OrchestrationV2TurnItem): string =>
  toIsoTimestamp(item.startedAt) ??
  toIsoTimestamp(item.updatedAt) ??
  toIsoTimestamp(Reflect.get(item, "createdAt")) ??
  DateTime.formatIso(DateTime.nowUnsafe());

const stepIdOf = (turnId: string, item: OrchestrationV2TurnItem): string => {
  if (typeof item.id === "string" && item.id.length > 0) return item.id;
  if (
    item.type === "assistant_message" &&
    typeof item.messageId === "string" &&
    item.messageId.length > 0
  ) {
    return item.messageId;
  }
  return `${turnId}:${item.type}:${item.ordinal}`;
};

const mapStepStatus = (status: string | undefined): OpenBotChannelStepStatus => {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
    case "interrupted":
    case "cancelled":
      return "failed";
    default:
      return "running";
  }
};

const extractToolError = (output: unknown): string | undefined => {
  if (typeof output === "string") return tailText(output);
  if (!Predicate.isObject(output)) return undefined;
  for (const key of ["error", "message", "stderr", "detail"]) {
    const candidate = Reflect.get(output, key);
    if (typeof candidate === "string") {
      const text = tailText(candidate);
      if (text !== undefined) return text;
    }
  }
  return undefined;
};

const formatDynamicToolLabel = (
  item: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
): string => {
  const knownTitle = dynamicToolTitle(item.toolName, item.input, item.title);
  if (knownTitle !== undefined) return truncateLabel(knownTitle);
  const title = trimmed(item.title);
  const toolName = trimmed(item.toolName);
  if (
    title !== undefined &&
    (toolName === undefined || title.toLowerCase() !== toolName.toLowerCase())
  ) {
    return truncateLabel(title);
  }
  if (toolName !== undefined) {
    const target = pathBasename(collectToolFilePaths(item.input)[0]);
    const combined =
      target !== undefined && !toolName.includes(target) ? `${toolName} ${target}` : toolName;
    return truncateLabel(combined);
  }
  return truncateLabel(title ?? "Tool");
};

const formatWorkStep = (
  turnId: string,
  agentId: string,
  item: OrchestrationV2TurnItem,
  previous: OpenBotChannelWorkStep | undefined,
): OpenBotChannelWorkStep | null => {
  const id = stepIdOf(turnId, item);
  const startedAt = previous?.startedAt ?? initialTimestamp(item);
  switch (item.type) {
    case "command_execution": {
      if (id.includes("workspace-preparation")) return null;
      const status: OpenBotChannelStepStatus =
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled" ||
        (item.exitCode != null && item.exitCode !== 0)
          ? "failed"
          : item.status === "completed"
            ? "completed"
            : "running";
      const label = truncateLabel(
        trimmed(item.title) ?? firstNonEmptyLine(item.input) ?? "Running command",
      );
      const error =
        status === "failed"
          ? (tailText(item.output) ??
            (item.exitCode != null && item.exitCode !== 0
              ? `Exit code ${item.exitCode}`
              : undefined))
          : undefined;
      return {
        id,
        agentId,
        turnId,
        kind: "command",
        label,
        status,
        startedAt,
        ...(error !== undefined ? { error } : {}),
      };
    }
    case "file_change":
      return {
        id,
        agentId,
        turnId,
        kind: "file_change",
        label: truncateLabel(trimmed(item.title) ?? trimmed(item.fileName) ?? "Editing file"),
        status: mapStepStatus(item.status),
        startedAt,
      };
    case "file_search":
      return {
        id,
        agentId,
        turnId,
        kind: "file_search",
        label: truncateLabel(trimmed(item.title) ?? trimmed(item.pattern) ?? "Searching files"),
        status: mapStepStatus(item.status),
        startedAt,
      };
    case "web_search":
      return {
        id,
        agentId,
        turnId,
        kind: "web_search",
        label: truncateLabel(
          trimmed(item.title) ?? trimmed(item.patterns?.[0]) ?? "Searching the web",
        ),
        status: mapStepStatus(item.status),
        startedAt,
      };
    case "dynamic_tool": {
      const status = mapStepStatus(item.status);
      const error = status === "failed" ? extractToolError(item.output) : undefined;
      return {
        id,
        agentId,
        turnId,
        kind: "tool",
        label: formatDynamicToolLabel(item),
        status,
        startedAt,
        ...(error !== undefined ? { error } : {}),
      };
    }
    case "subagent":
      return {
        id,
        agentId,
        turnId,
        kind: "subagent",
        label: truncateLabel(
          trimmed(item.title) ??
            firstNonEmptyLine(item.progress) ??
            firstNonEmptyLine(item.prompt) ??
            "Running subagent",
        ),
        status: mapStepStatus(item.status),
        startedAt,
      };
    case "reasoning": {
      const label = extractReasoningLabel(item.text);
      if (label === undefined) return null;
      const status: OpenBotChannelStepStatus =
        item.status === "failed" || item.status === "interrupted" || item.status === "cancelled"
          ? "failed"
          : item.status === "completed"
            ? "completed"
            : item.streaming
              ? "running"
              : mapStepStatus(item.status);
      return {
        id,
        agentId,
        turnId,
        kind: "thinking",
        label,
        status,
        startedAt,
      };
    }
    case "assistant_message": {
      if (item.phase !== "commentary") return null;
      const line = firstNonEmptyLine(item.text);
      if (line === undefined) return null;
      const status: OpenBotChannelStepStatus =
        item.status === "failed" || item.status === "interrupted" || item.status === "cancelled"
          ? "failed"
          : item.streaming
            ? "running"
            : item.status !== undefined
              ? mapStepStatus(item.status)
              : "completed";
      return {
        id,
        agentId,
        turnId,
        kind: "thinking",
        label: truncateLabel(line),
        status,
        startedAt,
      };
    }
    default:
      return null;
  }
};

const noteStep = (item: OrchestrationV2TurnItem) => {
  switch (item.type) {
    case "command_execution":
    case "file_change":
    case "web_search":
    case "file_search":
    case "subagent":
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
      state = {
        quiet: false,
        acted: false,
        answered: false,
        results: new Set(),
        steps: new Map(),
      };
      this.#running.set(turnId, state);
    }
    return state;
  }

  begin(turnId: string): void {
    this.#start(turnId);
  }

  observe(
    turnId: string,
    item: OrchestrationV2TurnItem,
    meta?: { readonly channelId: string; readonly agentId: string },
  ): boolean {
    if (item.type == "assistant_message") {
      if (item.phase == "commentary") {
        const state = this.#start(turnId);
        if (!item.streaming && item.text.trim()) {
          state.pending = { id: narrationId(item.messageId), ordinal: item.ordinal };
        }
      } else if (!item.streaming && item.text.trim()) {
        this.#start(turnId).answered = true;
      }
    } else {
      const step = noteStep(item);
      if (step !== null) {
        const state = this.#start(turnId);
        state.acted = true;
        // Completion of an already open tool does not tell us what follows the narration.
        if (state.pending && item.ordinal > state.pending.ordinal) {
          if (step == "result") state.results.add(state.pending.id);
          delete state.pending;
        }
      }
    }

    const existingState = this.#running.get(turnId);
    const channelId = meta?.channelId ?? existingState?.channelId;
    const agentId = meta?.agentId ?? existingState?.agentId;
    if (channelId === undefined || agentId === undefined) return false;

    const state = existingState ?? this.#start(turnId);
    state.channelId = channelId;
    state.agentId = agentId;

    const id = stepIdOf(turnId, item);
    const prev = state.steps.get(id);
    const next = formatWorkStep(turnId, agentId, item, prev);
    if (next === null) return false;

    if (prev !== undefined) {
      if (
        prev.kind === next.kind &&
        prev.label === next.label &&
        prev.status === next.status &&
        prev.error === next.error
      ) {
        return false;
      }
      state.steps.set(id, next);
      return true;
    }

    if (state.steps.size >= MAX_STEPS_PER_TURN) {
      let evictId: string | undefined;
      for (const [candidateId, candidate] of state.steps) {
        if (candidate.status === "completed") {
          evictId = candidateId;
          break;
        }
      }
      if (evictId === undefined) {
        evictId = state.steps.keys().next().value;
      }
      if (evictId !== undefined) state.steps.delete(evictId);
    }
    state.steps.set(id, next);
    return true;
  }

  channelSteps(channelId: string): readonly OpenBotChannelWorkStep[] {
    const collected: OpenBotChannelWorkStep[] = [];
    for (const state of this.#running.values()) {
      if (state.channelId !== channelId || state.steps.size === 0) continue;
      for (const step of state.steps.values()) {
        collected.push(step);
      }
    }
    if (collected.length <= 1) return collected;
    collected.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    return collected.length > MAX_CHANNEL_STEPS ? collected.slice(-MAX_CHANNEL_STEPS) : collected;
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
    if (!state) return false;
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
    state.steps.clear();
    if (status != "completed") state.quiet = false;
    // The final snapshot, empty-turn retry check, and late events still need the turn's state.
    this.#ended.set(turnId, state);
    if (this.#ended.size > 256) {
      const oldest = this.#ended.keys().next().value;
      if (oldest !== undefined) this.#ended.delete(oldest);
    }
    return status == "completed" ? state.failure : undefined;
  }
}
