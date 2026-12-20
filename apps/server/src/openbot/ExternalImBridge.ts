import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type {
  ExternalInteractiveAction,
  ExternalInteractiveMessageBody,
  ExternalMessageButton,
} from "./BotMessaging.ts";

const STATUS_EDIT_MIN_INTERVAL_MS = 1_500;
const STATUS_PREVIEW_MAX_CHARS = 320;
const APPROVAL_PROMPT_MAX_CHARS = 1_500;

export interface ExternalImMessagingPort {
  readonly postStatusMessage: (
    target: string,
    body: ExternalInteractiveMessageBody,
  ) => Effect.Effect<{ readonly ok: boolean; readonly messageId: string | null }>;
  readonly editStatusMessage: (
    target: string,
    messageId: string,
    body: ExternalInteractiveMessageBody,
  ) => Effect.Effect<{ readonly ok: boolean; readonly messageId: string | null }>;
  readonly deleteStatusMessage: (
    target: string,
    messageId: string,
  ) => Effect.Effect<{ readonly ok: boolean }>;
  readonly postPrivateReply: (
    target: string,
    userId: string,
    text: string,
    replyHandle?: string,
  ) => Effect.Effect<{ readonly ok: boolean }>;
  readonly sendStatusUpdate: (
    target: string,
    status: { readonly type: "working" | "completed" | "failed" | "stopped" },
  ) => Effect.Effect<{ readonly ok: boolean }>;
}

export interface ExternalRunEntry {
  readonly bindingKey: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly deliveryId: string;
  threadId: string | null;
  turnId: string | null;
  readonly requesterId: string | null;
  readonly stopToken: string;
  statusMessageId: string | null;
  lastEditedAt: number;
  lastText: string;
  stopped: boolean;
  messaging: ExternalImMessagingPort;
  onStop: () => Effect.Effect<void>;
}

export interface ExternalApprovalRegistration {
  readonly kind: "askUi" | "vault" | "email" | "tool";
  readonly requestId: string;
  readonly agentId: string;
  readonly threadId?: string | null;
  readonly title: string;
  readonly message: string;
  readonly approveLabel?: string;
  readonly declineLabel?: string;
  readonly danger?: boolean;
  readonly resolve: (decision: "accept" | "decline") => Effect.Effect<void>;
}

interface PendingExternalApproval {
  readonly token: string;
  readonly kind: ExternalApprovalRegistration["kind"];
  readonly requestId: string;
  readonly bindingKey: string;
  readonly requesterId: string | null;
  readonly promptMessageId: string | null;
  readonly promptText: string;
  readonly messaging: ExternalImMessagingPort;
  readonly resolve: (decision: "accept" | "decline") => Effect.Effect<void>;
  resolved: boolean;
}

const truncate = (value: string, max: number): string => {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
};

const stopButtons = (token: string): ReadonlyArray<ExternalMessageButton> => [
  { action: "stop", label: "Stop", token, style: "danger" },
];

export const makeExternalImBridge = Effect.fn("OpenBot.makeExternalImBridge")(function* (
  messaging: ExternalImMessagingPort,
) {
  const random = yield* SecureRandom.SecureRandom;
  const runsByKey = new Map<string, ExternalRunEntry>();
  const runsByStopToken = new Map<string, ExternalRunEntry>();
  const runsByThreadId = new Map<string, ExternalRunEntry>();
  const runsByAgentId = new Map<string, Set<ExternalRunEntry>>();
  const approvalsByToken = new Map<string, PendingExternalApproval>();
  const approvalsByRequestKey = new Map<string, PendingExternalApproval>();

  const requestKey = (kind: ExternalApprovalRegistration["kind"], requestId: string) =>
    `${kind}:${requestId}`;

  const findActiveRun = (agentId: string, threadId?: string | null): ExternalRunEntry | null => {
    if (threadId) {
      const byThread = runsByThreadId.get(threadId);
      if (byThread && !byThread.stopped) return byThread;
    }
    const byAgent = runsByAgentId.get(agentId);
    if (!byAgent || byAgent.size === 0) return null;
    let latest: ExternalRunEntry | null = null;
    for (const entry of byAgent) {
      if (!entry.stopped) latest = entry;
    }
    return latest;
  };

  const startRun = Effect.fn("ExternalImBridge.startRun")(function* (input: {
    readonly bindingKey: string;
    readonly agentId: string;
    readonly agentName: string;
    readonly deliveryId: string;
    readonly threadId?: string | null;
    readonly turnId?: string | null;
    readonly requesterId?: string | null;
    readonly messaging?: ExternalImMessagingPort;
    readonly onStop: () => Effect.Effect<void>;
  }) {
    const activeMessaging = input.messaging ?? messaging;
    const existing = runsByKey.get(input.bindingKey);
    if (existing) {
      if (input.threadId) {
        existing.threadId = input.threadId;
        runsByThreadId.set(input.threadId, existing);
      }
      if (input.turnId) existing.turnId = input.turnId;
      existing.messaging = activeMessaging;
      existing.onStop = input.onStop;
      return existing;
    }
    const stopToken = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
    const initialText = `${input.agentName} is working…`;
    yield* activeMessaging
      .sendStatusUpdate(input.bindingKey, { type: "working" })
      .pipe(Effect.ignore);
    const posted = yield* activeMessaging
      .postStatusMessage(input.bindingKey, {
        text: initialText,
        buttons: stopButtons(stopToken),
        kind: "working",
      })
      .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
    const now = yield* Clock.currentTimeMillis;
    const entry: ExternalRunEntry = {
      bindingKey: input.bindingKey,
      agentId: input.agentId,
      agentName: input.agentName,
      deliveryId: input.deliveryId,
      threadId: input.threadId ?? null,
      turnId: input.turnId ?? null,
      requesterId: input.requesterId ?? null,
      stopToken,
      statusMessageId: posted.ok ? posted.messageId : null,
      lastEditedAt: now,
      lastText: initialText,
      stopped: false,
      messaging: activeMessaging,
      onStop: input.onStop,
    };
    runsByKey.set(input.bindingKey, entry);
    runsByStopToken.set(stopToken, entry);
    if (entry.threadId) runsByThreadId.set(entry.threadId, entry);
    const set = runsByAgentId.get(entry.agentId) ?? new Set<ExternalRunEntry>();
    set.add(entry);
    runsByAgentId.set(entry.agentId, set);
    return entry;
  });

  const attachThread = (
    bindingKey: string,
    threadId: string,
    turnId: string,
    onStop?: () => Effect.Effect<void>,
  ) => {
    const entry = runsByKey.get(bindingKey);
    if (!entry) return;
    if (entry.threadId && entry.threadId !== threadId) {
      runsByThreadId.delete(entry.threadId);
    }
    entry.threadId = threadId;
    entry.turnId = turnId;
    if (onStop) entry.onStop = onStop;
    runsByThreadId.set(threadId, entry);
  };

  const updateProgress = Effect.fn("ExternalImBridge.updateProgress")(function* (
    threadIdOrKey: string,
    narrative: string,
  ) {
    const entry = runsByThreadId.get(threadIdOrKey) ?? runsByKey.get(threadIdOrKey);
    if (!entry || entry.stopped || !entry.statusMessageId) return;
    const trimmed = narrative.trim();
    if (trimmed.length === 0) return;
    const nextText = `${entry.agentName} is working…\n${truncate(trimmed, STATUS_PREVIEW_MAX_CHARS)}`;
    if (nextText === entry.lastText) return;
    const now = yield* Clock.currentTimeMillis;
    if (now - entry.lastEditedAt < STATUS_EDIT_MIN_INTERVAL_MS) return;
    entry.lastEditedAt = now;
    entry.lastText = nextText;
    yield* entry.messaging
      .editStatusMessage(entry.bindingKey, entry.statusMessageId, {
        text: nextText,
        buttons: stopButtons(entry.stopToken),
      })
      .pipe(Effect.ignore);
  });

  const cleanupRun = (entry: ExternalRunEntry) => {
    runsByKey.delete(entry.bindingKey);
    runsByStopToken.delete(entry.stopToken);
    if (entry.threadId) runsByThreadId.delete(entry.threadId);
    const set = runsByAgentId.get(entry.agentId);
    if (set) {
      set.delete(entry);
      if (set.size === 0) runsByAgentId.delete(entry.agentId);
    }
  };

  const finishRun = Effect.fn("ExternalImBridge.finishRun")(function* (
    bindingKey: string,
    outcome: "completed" | "failed" | "stopped",
    options: {
      readonly clearStatusMessage?: boolean;
      readonly summaryText?: string;
      readonly messaging?: ExternalImMessagingPort;
    } = {},
  ): Effect.fn.Return<{ readonly replacedStatusMessageId: string | null }> {
    const entry = runsByKey.get(bindingKey);
    const activeMessaging = options.messaging ?? entry?.messaging ?? messaging;
    if (!entry) {
      yield* activeMessaging.sendStatusUpdate(bindingKey, { type: outcome }).pipe(Effect.ignore);
      return { replacedStatusMessageId: null };
    }
    cleanupRun(entry);
    const statusMessageId = entry.statusMessageId;
    if (statusMessageId) {
      if (options.clearStatusMessage) {
        yield* activeMessaging
          .deleteStatusMessage(entry.bindingKey, statusMessageId)
          .pipe(Effect.ignore);
      } else if (options.summaryText) {
        yield* activeMessaging
          .editStatusMessage(entry.bindingKey, statusMessageId, {
            text: options.summaryText,
            buttons: [],
          })
          .pipe(Effect.ignore);
      }
    }
    yield* activeMessaging
      .sendStatusUpdate(entry.bindingKey, { type: outcome })
      .pipe(Effect.ignore);
    return { replacedStatusMessageId: statusMessageId };
  });

  const statusMessageIdFor = (bindingKey: string): string | null =>
    runsByKey.get(bindingKey)?.statusMessageId ?? null;

  const surfaceApproval = Effect.fn("ExternalImBridge.surfaceApproval")(function* (
    input: ExternalApprovalRegistration,
  ): Effect.fn.Return<{ readonly posted: boolean; readonly token: string | null }> {
    const run = findActiveRun(input.agentId, input.threadId);
    if (!run) return { posted: false, token: null };
    const key = requestKey(input.kind, input.requestId);
    const existing = approvalsByRequestKey.get(key);
    if (existing && !existing.resolved) {
      return { posted: true, token: existing.token };
    }
    const token = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 16);
    const promptText = truncate(`**${input.title}**\n${input.message}`, APPROVAL_PROMPT_MAX_CHARS);
    const buttons: ReadonlyArray<ExternalMessageButton> = [
      {
        action: "accept",
        label: input.approveLabel ?? "Approve",
        token,
        style: input.danger ? "danger" : "primary",
      },
      {
        action: "decline",
        label: input.declineLabel ?? "Deny",
        token,
        style: "danger",
      },
    ];
    const posted = yield* run.messaging
      .postStatusMessage(run.bindingKey, { text: promptText, buttons, kind: "approval" })
      .pipe(Effect.orElseSucceed(() => ({ ok: false, messageId: null })));
    if (!posted.ok) return { posted: false, token: null };
    const record: PendingExternalApproval = {
      token,
      kind: input.kind,
      requestId: input.requestId,
      bindingKey: run.bindingKey,
      requesterId: run.requesterId,
      promptMessageId: posted.messageId,
      promptText,
      messaging: run.messaging,
      resolve: input.resolve,
      resolved: false,
    };
    approvalsByToken.set(token, record);
    approvalsByRequestKey.set(key, record);
    return { posted: true, token };
  });

  const markApprovalResolvedExternally = Effect.fn(
    "ExternalImBridge.markApprovalResolvedExternally",
  )(function* (kind: ExternalApprovalRegistration["kind"], requestId: string, label: string) {
    const key = requestKey(kind, requestId);
    const record = approvalsByRequestKey.get(key);
    if (!record || record.resolved) return;
    record.resolved = true;
    approvalsByToken.delete(record.token);
    approvalsByRequestKey.delete(key);
    if (record.promptMessageId) {
      yield* record.messaging
        .editStatusMessage(record.bindingKey, record.promptMessageId, {
          text: `${record.promptText}\n\n${label}`,
          buttons: [],
        })
        .pipe(Effect.ignore);
    }
  });

  const handleInteractiveAction = Effect.fn("ExternalImBridge.handleInteractiveAction")(function* (
    action: ExternalInteractiveAction,
  ) {
    if (action.type === "stop") {
      const run = runsByStopToken.get(action.token);
      if (!run || run.stopped) {
        return;
      }
      if (run.requesterId && (!action.actorId || action.actorId !== run.requesterId)) {
        if (action.actorId || action.replyHandle) {
          yield* run.messaging
            .postPrivateReply(
              run.bindingKey,
              action.actorId,
              "Only the person who started this request can stop it.",
              action.replyHandle,
            )
            .pipe(Effect.ignore);
        }
        return;
      }
      run.stopped = true;
      yield* run.onStop().pipe(Effect.ignore);
      yield* finishRun(run.bindingKey, "stopped", {
        summaryText: `${run.agentName} stopped.`,
      });
      return;
    }

    const approval = approvalsByToken.get(action.token);
    if (!approval || approval.resolved) {
      if (action.actorId || action.replyHandle) {
        const target = action.threadTs
          ? `${action.connectionId}:${action.chatId}:${action.threadTs}`
          : `${action.connectionId}:${action.chatId}`;
        yield* messaging
          .postPrivateReply(
            target,
            action.actorId,
            "This approval request is no longer active.",
            action.replyHandle,
          )
          .pipe(Effect.ignore);
      }
      return;
    }
    if (approval.requesterId && (!action.actorId || action.actorId !== approval.requesterId)) {
      if (action.actorId || action.replyHandle) {
        yield* approval.messaging
          .postPrivateReply(
            approval.bindingKey,
            action.actorId,
            "Only the person who sent the original request can approve or deny this.",
            action.replyHandle,
          )
          .pipe(Effect.ignore);
      }
      return;
    }
    approval.resolved = true;
    approvalsByToken.delete(approval.token);
    approvalsByRequestKey.delete(requestKey(approval.kind, approval.requestId));
    yield* approval.resolve(action.decision).pipe(Effect.ignore);
    if (approval.promptMessageId) {
      const suffix = action.decision === "accept" ? "✅ Approved" : "❌ Denied";
      yield* approval.messaging
        .editStatusMessage(approval.bindingKey, approval.promptMessageId, {
          text: `${approval.promptText}\n\n${suffix}`,
          buttons: [],
        })
        .pipe(Effect.ignore);
    }
  });

  return {
    startRun,
    attachThread,
    updateProgress,
    finishRun,
    statusMessageIdFor,
    findActiveRun,
    surfaceApproval,
    markApprovalResolvedExternally,
    handleInteractiveAction,
  };
});

export type ExternalImBridge = Effect.Success<ReturnType<typeof makeExternalImBridge>>;
