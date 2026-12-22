import {
  OpenBotChannelError,
  type OpenBotAskUiAction,
  type OpenBotAskUiAutoAnswer,
  type OpenBotAskUiButton,
  type OpenBotAskUiField,
  type OpenBotAskUiKind,
  type OpenBotAskUiRequest,
  type OpenBotAskUiResponder,
  type OpenBotAskUiResult,
  type OpenBotAskUiSettledRequest,
  type OpenBotAskUiSettledStatus,
  type OpenBotAskUiSnapshot,
  type OpenBotAskUiValue,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";

const DEFAULT_ASK_UI_TIMEOUT_MS = 180_000;
const MAX_PENDING_REQUESTS = 50;
const MAX_SETTLED_REQUESTS = 30;
const SETTLED_REQUEST_TTL_MS = 15 * 60_000;

export interface CreateAskUiRequestInput {
  readonly kind: OpenBotAskUiKind;
  readonly agentId: string;
  readonly agentName: string;
  readonly threadId?: string | null;
  readonly title: string;
  readonly message: string;
  readonly danger?: boolean;
  readonly steps?: readonly string[];
  readonly estimatedMinutes?: number | null;
  readonly fields?: readonly OpenBotAskUiField[];
  readonly actions?: readonly OpenBotAskUiButton[];
  readonly preview?: string;
  readonly confirmHold?: number;
  readonly allowText?: boolean;
  readonly autoAnswer?: OpenBotAskUiAutoAnswer;
  readonly outcome?: string;
  readonly respondedBy?: OpenBotAskUiResponder;
  readonly timeoutMs?: number;
}

export type AskUiDecision =
  | {
      readonly status: "answered";
      readonly requestId: string;
      readonly actionId: string;
      readonly values: Readonly<Record<string, OpenBotAskUiValue>>;
      readonly text?: string;
    }
  | {
      readonly status: "skipped";
      readonly requestId: string;
    }
  | {
      readonly status: "expired";
      readonly requestId: string;
    };

interface PendingAskUiEntry {
  readonly request: OpenBotAskUiRequest;
  readonly deferred: Deferred.Deferred<AskUiDecision>;
}

interface StoredSettledAskUiEntry {
  readonly settled: OpenBotAskUiSettledRequest;
  readonly settledAtMs: number;
}

export interface BotAskUiHooks {
  readonly onCreated?: (request: OpenBotAskUiRequest) => Effect.Effect<void>;
  readonly onResolved?: (
    request: OpenBotAskUiRequest,
    decision: AskUiDecision,
  ) => Effect.Effect<void>;
}

const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const OPTION_FIELD_KINDS = new Set<OpenBotAskUiField["kind"]>([
  "select",
  "segmented",
  "choice",
  "quick_replies",
]);

const parseMultiChoiceSelection = (raw: OpenBotAskUiValue | undefined): readonly string[] => {
  if (raw === undefined) return [];
  if (typeof raw !== "string") {
    return raw.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  }
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (entry): entry is string => typeof entry === "string" && entry.length > 0,
        );
      }
    } catch {
      // Fall through to comma-delimited parsing.
    }
  }
  return trimmed
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
};

const redactSecretFieldValues = (
  request: OpenBotAskUiRequest,
  values: Readonly<Record<string, OpenBotAskUiValue>>,
): Record<string, OpenBotAskUiValue> => {
  const secretFieldIds = new Set(
    request.fields
      .filter((field) => field.kind === "password" || field.secret === true)
      .map((field) => field.id),
  );
  const safeValues: Record<string, OpenBotAskUiValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!secretFieldIds.has(key)) {
      safeValues[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return safeValues;
};

export const makeBotAskUi = Effect.fn("OpenBot.askUi")(function* (
  changed: () => void,
  hooks?: BotAskUiHooks,
) {
  const random = yield* SecureRandom.SecureRandom;
  const clock = yield* Clock.Clock;
  const pending = new Map<string, PendingAskUiEntry>();
  const settled: StoredSettledAskUiEntry[] = [];

  const pruneSettled = (nowMs: number) => {
    const cutoff = nowMs - SETTLED_REQUEST_TTL_MS;
    while (settled.length > 0 && settled[0]!.settledAtMs < cutoff) {
      settled.shift();
    }
    while (settled.length > MAX_SETTLED_REQUESTS) {
      settled.shift();
    }
  };

  const recordSettled = (
    request: OpenBotAskUiRequest,
    status: OpenBotAskUiSettledStatus,
    nowMs: number,
    details?: {
      readonly actionId?: string;
      readonly values?: Readonly<Record<string, OpenBotAskUiValue>>;
      readonly text?: string;
      readonly autoAnswer?: OpenBotAskUiAutoAnswer;
      readonly outcome?: string;
      readonly respondedBy?: OpenBotAskUiResponder;
    },
  ) => {
    pruneSettled(nowMs);
    const matchedButton = details?.actionId
      ? request.actions.find((button) => button.id === details.actionId)
      : undefined;
    const safeValues =
      details?.values !== undefined ? redactSecretFieldValues(request, details.values) : undefined;
    const autoAnswer = details?.autoAnswer ?? request.autoAnswer;
    const outcome = details?.outcome ?? request.outcome;
    const respondedBy = details?.respondedBy ?? request.respondedBy;
    settled.push({
      settledAtMs: nowMs,
      settled: {
        request: {
          ...request,
          status,
          ...(autoAnswer !== undefined ? { autoAnswer } : {}),
          ...(outcome !== undefined ? { outcome } : {}),
          ...(respondedBy !== undefined ? { respondedBy } : {}),
        },
        status,
        ...(details?.actionId !== undefined ? { actionId: details.actionId } : {}),
        ...(matchedButton !== undefined ? { actionLabel: matchedButton.label } : {}),
        ...(safeValues !== undefined ? { values: safeValues } : {}),
        ...(details?.text !== undefined ? { text: details.text } : {}),
        ...(autoAnswer !== undefined ? { autoAnswer } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        ...(respondedBy !== undefined ? { respondedBy } : {}),
        settledAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
      },
    });
    pruneSettled(nowMs);
  };

  const snapshot = (): OpenBotAskUiSnapshot => {
    pruneSettled(clock.currentTimeMillisUnsafe());
    return {
      pendingRequests: [...pending.values()].map((entry) => entry.request),
      settledRequests: settled.map((entry) => entry.settled),
    };
  };

  const settleEntry = Effect.fn("OpenBot.askUiSettle")(function* (
    requestId: string,
    decision: AskUiDecision,
    respondedBy?: OpenBotAskUiResponder,
  ) {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
    const nowMs = yield* Clock.currentTimeMillis;
    recordSettled(entry.request, decision.status, nowMs, {
      ...(decision.status === "answered"
        ? {
            actionId: decision.actionId,
            values: decision.values,
            ...(decision.text !== undefined ? { text: decision.text } : {}),
          }
        : {}),
      ...(respondedBy !== undefined ? { respondedBy } : {}),
    });
    yield* Deferred.succeed(entry.deferred, decision);
    if (hooks?.onResolved) {
      yield* hooks.onResolved(entry.request, decision).pipe(Effect.ignore);
    }
    changed();
    return true;
  });

  const requestInput = Effect.fn("OpenBot.askUiRequest")(function* (
    input: CreateAskUiRequestInput,
  ): Effect.fn.Return<AskUiDecision, OpenBotChannelError> {
    if (pending.size >= MAX_PENDING_REQUESTS) {
      return yield* refused("Too many pending interactive confirmation cards.");
    }
    const now = yield* DateTime.now;
    const timeoutMs = Math.max(
      1_000,
      Math.min(600_000, input.timeoutMs ?? DEFAULT_ASK_UI_TIMEOUT_MS),
    );
    const requestId = yield* random.uuidV4();
    const defaultActions: readonly OpenBotAskUiButton[] =
      input.kind === "acknowledge_request"
        ? [
            { id: "start", label: "Start", style: "primary" },
            { id: "cancel", label: "Cancel", style: "secondary" },
          ]
        : [
            {
              id: "confirm",
              label: input.danger ? "Confirm action" : "Approve",
              style: input.danger ? "danger" : "primary",
            },
            { id: "cancel", label: "Cancel", style: "secondary" },
          ];
    const request: OpenBotAskUiRequest = {
      requestId,
      kind: input.kind,
      agentId: input.agentId,
      agentName: input.agentName,
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      title: input.title,
      message: input.message,
      danger: input.danger ?? false,
      steps: [...(input.steps ?? [])],
      ...(input.estimatedMinutes !== undefined ? { estimatedMinutes: input.estimatedMinutes } : {}),
      fields: [...(input.fields ?? [])],
      actions: input.actions && input.actions.length > 0 ? [...input.actions] : [...defaultActions],
      ...(input.preview !== undefined ? { preview: input.preview } : {}),
      ...(input.confirmHold !== undefined ? { confirmHold: input.confirmHold } : {}),
      ...(input.allowText !== undefined ? { allowText: input.allowText } : {}),
      ...(input.autoAnswer !== undefined ? { autoAnswer: input.autoAnswer } : {}),
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      ...(input.respondedBy !== undefined ? { respondedBy: input.respondedBy } : {}),
      createdAt: DateTime.formatIso(now),
      expiresAt: DateTime.formatIso(DateTime.addDuration(now, Duration.millis(timeoutMs))),
      status: "pending",
    };

    const deferred = yield* Deferred.make<AskUiDecision>();
    pending.set(requestId, { request, deferred });
    changed();
    if (hooks?.onCreated) {
      yield* hooks.onCreated(request).pipe(Effect.ignore);
    }

    const outcome = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.ensuring(
        Effect.sync(() => {
          const remaining = pending.get(requestId);
          if (remaining) {
            pending.delete(requestId);
            recordSettled(remaining.request, "expired", clock.currentTimeMillisUnsafe());
            changed();
          }
        }),
      ),
    );
    if (Option.isNone(outcome)) {
      const decision: AskUiDecision = { status: "expired", requestId };
      if (hooks?.onResolved) {
        yield* hooks.onResolved(request, decision).pipe(Effect.ignore);
      }
      return decision;
    }
    return outcome.value;
  });

  const action = Effect.fn("OpenBot.askUiAction")(function* (
    input: OpenBotAskUiAction,
    respondedBy?: OpenBotAskUiResponder,
  ): Effect.fn.Return<OpenBotAskUiResult, OpenBotChannelError> {
    const entry = pending.get(input.requestId);
    if (!entry) {
      return yield* notFound(`No pending confirmation card ${input.requestId}.`);
    }
    if (input._tag === "skip") {
      yield* settleEntry(
        input.requestId,
        { status: "skipped", requestId: input.requestId },
        respondedBy,
      );
      return { _tag: "snapshot", snapshot: snapshot() };
    }
    const allowedAction =
      input.actionId === "_text" ||
      entry.request.actions.some((button) => button.id === input.actionId);
    if (!allowedAction) {
      return yield* refused(`Unknown action "${input.actionId}" for card ${input.requestId}.`);
    }
    const values: Record<string, OpenBotAskUiValue> = { ...input.values };
    const normalizedActionId = input.actionId.trim().toLowerCase();
    const skipsFieldValidation =
      input.actionId === "_text" ||
      normalizedActionId === "cancel" ||
      normalizedActionId === "decline" ||
      normalizedActionId === "dismiss";
    if (!skipsFieldValidation) {
      for (const field of entry.request.fields) {
        const rawValue = values[field.id];
        if (field.required) {
          const hasValue =
            field.kind === "choice" && field.multiple === true
              ? parseMultiChoiceSelection(rawValue).length > 0
              : typeof rawValue === "string"
                ? Boolean(rawValue.trim().length)
                : Array.isArray(rawValue) && rawValue.some((entry) => entry.trim().length > 0);
          if (!hasValue) {
            return yield* refused(`Field "${field.label}" is required.`);
          }
        }
        if (OPTION_FIELD_KINDS.has(field.kind) && field.options && rawValue !== undefined) {
          const hasContent =
            typeof rawValue === "string" ? rawValue.length > 0 : rawValue.length > 0;
          if (!hasContent) continue;
          if (field.kind === "choice" && field.multiple === true) {
            const selected = parseMultiChoiceSelection(rawValue);
            if (selected.some((option) => !field.options!.includes(option))) {
              return yield* refused(`Invalid option for field "${field.label}".`);
            }
          } else if (typeof rawValue !== "string") {
            if (rawValue.some((option) => !field.options!.includes(option))) {
              return yield* refused(`Invalid option for field "${field.label}".`);
            }
          } else if (!field.options.includes(rawValue)) {
            return yield* refused(`Invalid option for field "${field.label}".`);
          }
        }
      }
    }
    yield* settleEntry(
      input.requestId,
      {
        status: "answered",
        requestId: input.requestId,
        actionId: input.actionId,
        values,
        ...(input.text !== undefined ? { text: input.text } : {}),
      },
      respondedBy,
    );
    return { _tag: "snapshot", snapshot: snapshot() };
  });

  const close = Effect.fn("OpenBot.askUiClose")(function* () {
    const entries = [...pending.values()];
    pending.clear();
    const nowMs = yield* Clock.currentTimeMillis;
    for (const entry of entries) {
      recordSettled(entry.request, "closed", nowMs);
      yield* Deferred.succeed(entry.deferred, {
        status: "expired",
        requestId: entry.request.requestId,
      });
    }
    if (entries.length > 0) {
      changed();
    }
  });

  return {
    snapshot,
    requestInput,
    action,
    close,
  };
});

export type BotAskUi = Effect.Success<ReturnType<typeof makeBotAskUi>>;
