import {
  OpenBotChannelError,
  type OpenBotAskUiAction,
  type OpenBotAskUiButton,
  type OpenBotAskUiField,
  type OpenBotAskUiKind,
  type OpenBotAskUiRequest,
  type OpenBotAskUiResult,
  type OpenBotAskUiSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";

const DEFAULT_ASK_UI_TIMEOUT_MS = 180_000;
const MAX_PENDING_REQUESTS = 50;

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
  readonly timeoutMs?: number;
}

export type AskUiDecision =
  | {
      readonly status: "answered";
      readonly requestId: string;
      readonly actionId: string;
      readonly values: Readonly<Record<string, string>>;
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

export interface BotAskUiHooks {
  readonly onCreated?: (request: OpenBotAskUiRequest) => Effect.Effect<void>;
  readonly onResolved?: (
    request: OpenBotAskUiRequest,
    decision: AskUiDecision,
  ) => Effect.Effect<void>;
}

const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

export const makeBotAskUi = Effect.fn("OpenBot.askUi")(function* (
  changed: () => void,
  hooks?: BotAskUiHooks,
) {
  const random = yield* SecureRandom.SecureRandom;
  const pending = new Map<string, PendingAskUiEntry>();

  const snapshot = (): OpenBotAskUiSnapshot => ({
    pendingRequests: [...pending.values()].map((entry) => entry.request),
  });

  const settleEntry = Effect.fn("OpenBot.askUiSettle")(function* (
    requestId: string,
    decision: AskUiDecision,
  ) {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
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
          if (pending.delete(requestId)) {
            changed();
          }
        }),
      ),
    );
    if (Option.isNone(outcome)) {
      return { status: "expired", requestId };
    }
    return outcome.value;
  });

  const action = Effect.fn("OpenBot.askUiAction")(function* (
    input: OpenBotAskUiAction,
  ): Effect.fn.Return<OpenBotAskUiResult, OpenBotChannelError> {
    const entry = pending.get(input.requestId);
    if (!entry) {
      return yield* notFound(`No pending confirmation card ${input.requestId}.`);
    }
    if (input._tag === "skip") {
      yield* settleEntry(input.requestId, { status: "skipped", requestId: input.requestId });
      return { _tag: "snapshot", snapshot: snapshot() };
    }
    const allowedAction =
      input.actionId === "_text" ||
      entry.request.actions.some((button) => button.id === input.actionId);
    if (!allowedAction) {
      return yield* refused(`Unknown action "${input.actionId}" for card ${input.requestId}.`);
    }
    const values: Record<string, string> = { ...input.values };
    if (input.actionId !== "cancel" && input.actionId !== "_text") {
      for (const field of entry.request.fields) {
        if (field.required && !values[field.id]?.trim().length) {
          return yield* refused(`Field "${field.label}" is required.`);
        }
        if (
          field.kind === "select" &&
          field.options &&
          values[field.id] !== undefined &&
          !field.options.includes(values[field.id]!)
        ) {
          return yield* refused(`Invalid option for field "${field.label}".`);
        }
      }
    }
    yield* settleEntry(input.requestId, {
      status: "answered",
      requestId: input.requestId,
      actionId: input.actionId,
      values,
      ...(input.text !== undefined ? { text: input.text } : {}),
    });
    return { _tag: "snapshot", snapshot: snapshot() };
  });

  const close = Effect.fn("OpenBot.askUiClose")(function* () {
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      yield* Deferred.succeed(entry.deferred, {
        status: "expired",
        requestId: entry.request.requestId,
      });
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
