import type { OpenBotAskUiRequest } from "@t3tools/contracts/openbotAskUi";
import type { OpenBotEmailPendingConfirmation } from "@t3tools/contracts/openbotEmail";
import type { OpenBotNearSignRequest } from "@t3tools/contracts/openbotExtensions";
import type { OpenBotMobileBridgeRequest } from "@t3tools/contracts/openbotMobileBridge";
import type { OpenBotVaultSecretRequest } from "@t3tools/contracts/openbotVault";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const AGENT_RUNTIME_ATTENTION_LIMIT = 4;
const DETACHED_QUESTION_RESTART_HOLD_MS = 24 * 60 * 60_000;

const ATTENTION_QUEUE_ITEM_LIMIT = 100;
const ATTENTION_QUEUE_PICTURE_LIMIT = 4;
const ATTENTION_QUEUE_TITLE_LIMIT = 200;
const ATTENTION_QUEUE_SUMMARY_LIMIT = 500;

export type AttentionSource =
  | "ask-ui"
  | "vault"
  | "email"
  | "near"
  | "mobile-bridge"
  | "orchestration"
  | "browser-takeover"
  | "credits-hold"
  | "media-approval";

export type AttentionKind = "prompt" | "approval" | "takeover";
export type AgentPersonWait = "approval" | "answer" | "browser";
export type AttentionPermission = "any" | "privileged" | "admin" | "owner";
export type AttentionQueueKind = "failed" | "question" | "approval" | "takeover" | "reply";

export class InactiveAttentionRequest extends Schema.TaggedError<InactiveAttentionRequest>()(
  "InactiveAttentionRequest",
  {
    requestId: Schema.String,
    kind: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.reason) return this.reason;
    if (this.kind === "prompt") return "This prompt is no longer active.";
    if (this.kind === "approval") return "This approval is no longer active.";
    return "This attention request is no longer active.";
  }
}

export class ForbiddenAttentionAnswer extends Schema.TaggedError<ForbiddenAttentionAnswer>()(
  "ForbiddenAttentionAnswer",
  {
    requestId: Schema.String,
    requiredRole: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.reason) return this.reason;
    if (this.requiredRole === "owner") return "Only the server owner can approve this action.";
    if (this.requiredRole === "admin") {
      return "Only the server owner or an admin can choose this action.";
    }
    return "You are not allowed to answer this attention request.";
  }
}

export class AttentionResolveError extends Schema.TaggedError<AttentionResolveError>()(
  "AttentionResolveError",
  {
    requestId: Schema.String,
    source: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to resolve attention request ${this.requestId} (${this.source}).`;
  }
}

export const isInactiveAttentionRequest = Schema.is(InactiveAttentionRequest);
export const isForbiddenAttentionAnswer = Schema.is(ForbiddenAttentionAnswer);

export interface AttentionResponder {
  readonly memberId?: string | null;
  readonly privileged?: boolean;
  readonly owner?: boolean;
  readonly canAdminister?: boolean;
  readonly local?: boolean;
}

export interface AttentionEntry {
  readonly requestId: string;
  readonly source: AttentionSource;
  readonly kind: AttentionKind;
  readonly agentId: string;
  readonly threadId: string | null;
  readonly turnId: string | null;
  readonly title: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly permission?: AttentionPermission;
  readonly ownerMemberId?: string | null;
  readonly detached?: boolean;
  readonly detachedAtMs?: number;
  readonly subagent?: boolean;
  readonly autoAnswer?: boolean;
  readonly requiresOpenBot?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RegisterAttentionRequestInput extends Omit<AttentionEntry, "createdAt"> {
  readonly createdAt?: string;
  readonly resolve?: (
    answer: unknown,
    responder?: AttentionResponder,
  ) => Effect.Effect<void, Error>;
}

export interface AttentionSourceAdapter {
  readonly source: AttentionSource;
  readonly listPending: () => readonly AttentionEntry[];
  readonly resolve?: (
    requestId: string,
    answer: unknown,
    responder?: AttentionResponder,
  ) => Effect.Effect<void, Error>;
}

export interface AttentionListFilter {
  readonly agentId?: string;
  readonly threadId?: string;
  readonly turnId?: string;
  readonly source?: AttentionSource;
  readonly kind?: AttentionKind;
}

export interface RuntimeAttentionSummary {
  readonly attentionComplete: boolean;
  readonly pendingPrompts: readonly AttentionEntry[];
  readonly pendingApprovals: readonly AttentionEntry[];
  readonly pendingBrowserTakeovers: readonly AttentionEntry[];
}

export interface AttentionQueuePicture {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly mimeType: string;
  readonly width: number | null;
  readonly height: number | null;
}

export interface AttentionQueueItem {
  readonly id: string;
  readonly kind: AttentionQueueKind;
  readonly agentId: string;
  readonly taskId: string | null;
  readonly messageId: string | null;
  readonly title: string;
  readonly summary: string;
  readonly pictures: readonly AttentionQueuePicture[];
  readonly updatedAt: string | null;
}

export interface AttentionQueueTaskSource {
  readonly id: string;
  readonly agentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly state: "queued" | "running" | "idle" | "closed";
  readonly outcome: "completed" | "failed" | "interrupted" | null;
  readonly progress?: string | null;
  readonly error?: string | null;
  readonly updatedAt: string;
}

export interface AttentionQueueReplySource {
  readonly id: string;
  readonly text: string;
  readonly pictures?: readonly AttentionQueuePicture[];
}

export interface AttentionQueueInput {
  readonly agents: readonly { readonly id: string; readonly threadId: string | null }[];
  readonly tasks: (agentId: string) => readonly AttentionQueueTaskSource[];
  readonly unread: (task: AttentionQueueTaskSource) => boolean;
  readonly latestReply: (agentId: string, threadId: string) => AttentionQueueReplySource | null;
}

export interface AttentionRegistryHooks {
  readonly onChanged?: () => void;
  readonly onResolved?: (
    entry: AttentionEntry,
    answer: unknown,
    responder?: AttentionResponder,
  ) => void;
}

function respondsAsAdmin(responder: AttentionResponder | undefined): boolean {
  if (!responder) return true;
  return responder.canAdminister ?? responder.owner ?? false;
}

function respondsAsOwner(responder: AttentionResponder | undefined): boolean {
  return responder?.owner ?? true;
}

function respondsAsPrivileged(responder: AttentionResponder | undefined): boolean {
  if (!responder) return true;
  if (responder.privileged !== undefined) return responder.privileged;
  return respondsAsAdmin(responder);
}

function checkResponderAllowed(
  entry: AttentionEntry,
  responder: AttentionResponder | undefined,
): InactiveAttentionRequest | ForbiddenAttentionAnswer | null {
  if (responder?.local && entry.requiresOpenBot) {
    return new InactiveAttentionRequest({
      requestId: entry.requestId,
      kind: entry.kind,
    });
  }
  if (
    entry.ownerMemberId &&
    responder?.memberId &&
    responder.memberId !== entry.ownerMemberId &&
    !respondsAsAdmin(responder)
  ) {
    return new ForbiddenAttentionAnswer({
      requestId: entry.requestId,
      requiredRole: "owner",
      reason: "This attention request belongs to another user.",
    });
  }
  const permission = entry.permission ?? "any";
  if (permission === "owner" && !respondsAsOwner(responder)) {
    return new ForbiddenAttentionAnswer({
      requestId: entry.requestId,
      requiredRole: "owner",
    });
  }
  if (permission === "admin" && !respondsAsAdmin(responder)) {
    return new ForbiddenAttentionAnswer({
      requestId: entry.requestId,
      requiredRole: "admin",
    });
  }
  if (permission === "privileged" && !respondsAsPrivileged(responder)) {
    return new ForbiddenAttentionAnswer({
      requestId: entry.requestId,
      requiredRole: "admin",
    });
  }
  return null;
}

function clipText(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  let kept = "";
  for (const ch of trimmed) {
    if (kept.length + ch.length > limit - 1) break;
    kept += ch;
  }
  return `${kept}…`;
}

export function askUiRequestToAttentionEntry(request: OpenBotAskUiRequest): AttentionEntry {
  return {
    requestId: request.requestId,
    source: "ask-ui",
    kind: "prompt",
    agentId: request.agentId,
    threadId: request.threadId ?? null,
    turnId: null,
    title: request.title,
    summary: request.message,
    createdAt: request.createdAt,
    permission: request.danger ? "privileged" : "any",
    ...(request.autoAnswer !== undefined ? { autoAnswer: true } : {}),
  };
}

export function vaultRequestToAttentionEntry(request: OpenBotVaultSecretRequest): AttentionEntry {
  return {
    requestId: request.id,
    source: "vault",
    kind: "approval",
    agentId: request.agentId,
    threadId: null,
    turnId: null,
    title: request.label || request.kind,
    summary: request.reason || request.website || "",
    createdAt: request.createdAt,
    permission: "owner",
    requiresOpenBot: true,
  };
}

export function emailConfirmationToAttentionEntry(
  confirmation: Pick<
    OpenBotEmailPendingConfirmation,
    "id" | "agentId" | "subject" | "to" | "createdAt"
  >,
): AttentionEntry {
  return {
    requestId: confirmation.id,
    source: "email",
    kind: "approval",
    agentId: confirmation.agentId,
    threadId: null,
    turnId: null,
    title: confirmation.subject || "Send email",
    summary: confirmation.to.join(", "),
    createdAt: confirmation.createdAt,
    permission: "privileged",
  };
}

export function nearSignRequestToAttentionEntry(request: OpenBotNearSignRequest): AttentionEntry {
  const parts = [
    request.kind === "transfer" && request.amountNear
      ? `Transfer ${request.amountNear} NEAR`
      : request.kind,
    request.receiverId ? `to ${request.receiverId}` : "",
    request.methodName ? `(${request.methodName})` : "",
  ].filter(Boolean);
  return {
    requestId: request.id,
    source: "near",
    kind: "approval",
    agentId: request.botId ?? "code",
    threadId: null,
    turnId: null,
    title: parts.join(" ") || "NEAR signature",
    summary: request.reason || "",
    createdAt: request.createdAt,
    permission: "owner",
    requiresOpenBot: true,
  };
}

export function mobileBridgeRequestToAttentionEntry(
  request: OpenBotMobileBridgeRequest,
  ownerMemberId?: string | null,
): AttentionEntry {
  return {
    requestId: request.requestId,
    source: "mobile-bridge",
    kind: "approval",
    agentId: request.agentId,
    threadId: request.threadId ?? null,
    turnId: null,
    title: request.kind,
    summary: request.reason ?? "",
    createdAt: request.createdAt,
    permission: "any",
    ...(ownerMemberId !== undefined ? { ownerMemberId } : {}),
  };
}

interface DirectEntry {
  readonly entry: AttentionEntry;
  readonly resolve?: (
    answer: unknown,
    responder?: AttentionResponder,
  ) => Effect.Effect<void, Error>;
}

export interface AttentionRegistry {
  readonly register: (input: RegisterAttentionRequestInput) => Effect.Effect<AttentionEntry>;
  readonly unregister: (requestId: string) => boolean;
  readonly attachSource: (adapter: AttentionSourceAdapter) => () => void;
  readonly list: (filter?: AttentionListFilter) => readonly AttentionEntry[];
  readonly get: (requestId: string) => AttentionEntry | undefined;
  readonly agentIdForRequest: (requestId: string) => string | undefined;
  readonly pendingForAgent: (agentId: string) => readonly AttentionEntry[];
  readonly hasAttentionFor: (agentId: string) => boolean;
  readonly waitsFor: (agentId: string) => readonly AgentPersonWait[];
  readonly waitsForUser: (agentId: string, threadId: string) => boolean;
  readonly waitsForPersonInTurn: (agentId: string, turnId: string) => boolean;
  readonly hasAttentionForTurn: (threadId: string, turnId: string) => boolean;
  readonly hasDetachedQuestionHoldingRestart: (nowMs?: number) => boolean;
  readonly runtimeAttention: () => RuntimeAttentionSummary;
  readonly resolve: (
    requestId: string,
    answer: unknown,
    responder?: AttentionResponder,
  ) => Effect.Effect<
    AttentionEntry,
    InactiveAttentionRequest | ForbiddenAttentionAnswer | AttentionResolveError
  >;
  readonly clearForTurn: (threadId: string, turnId: string) => number;
  readonly clearForAgent: (agentId: string) => number;
  readonly buildQueue: (sources: AttentionQueueInput) => readonly AttentionQueueItem[];
}

export const makeAttentionRegistry = Effect.fn("AttentionRegistry.make")(function* (
  hooks?: AttentionRegistryHooks,
) {
  const clock = yield* Clock.Clock;
  const direct = new Map<string, DirectEntry>();
  const adapters = new Map<AttentionSource, AttentionSourceAdapter>();
  const resolvingIds = new Set<string>();

  const allEntries = (): AttentionEntry[] => {
    const seen = new Set<string>();
    const items: AttentionEntry[] = [];
    for (const { entry } of direct.values()) {
      seen.add(entry.requestId);
      items.push(entry);
    }
    for (const adapter of adapters.values()) {
      for (const entry of adapter.listPending()) {
        if (seen.has(entry.requestId)) continue;
        seen.add(entry.requestId);
        items.push(entry);
      }
    }
    return items;
  };

  const findEntryWithAdapter = (
    requestId: string,
  ): { readonly entry: AttentionEntry; readonly adapter: AttentionSourceAdapter | null } | null => {
    const directHit = direct.get(requestId);
    if (directHit) return { entry: directHit.entry, adapter: null };
    for (const adapter of adapters.values()) {
      const entry = adapter.listPending().find((candidate) => candidate.requestId === requestId);
      if (entry) return { entry, adapter };
    }
    return null;
  };

  const register = Effect.fn("AttentionRegistry.register")(function* (
    input: RegisterAttentionRequestInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const { resolve: resolver, ...rest } = input;
    const entry: AttentionEntry = {
      ...rest,
      createdAt: input.createdAt ?? DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
      ...(input.detached && input.detachedAtMs === undefined ? { detachedAtMs: nowMs } : {}),
    };
    direct.set(entry.requestId, {
      entry,
      ...(resolver !== undefined ? { resolve: resolver } : {}),
    });
    hooks?.onChanged?.();
    return entry;
  });

  const unregister = (requestId: string): boolean => {
    const removed = direct.delete(requestId);
    if (removed) hooks?.onChanged?.();
    return removed;
  };

  const attachSource = (adapter: AttentionSourceAdapter): (() => void) => {
    adapters.set(adapter.source, adapter);
    hooks?.onChanged?.();
    return () => {
      if (adapters.get(adapter.source) === adapter) {
        adapters.delete(adapter.source);
        hooks?.onChanged?.();
      }
    };
  };

  const list = (filter?: AttentionListFilter): readonly AttentionEntry[] => {
    const items = allEntries();
    if (!filter) return items;
    return items.filter(
      (entry) =>
        (filter.agentId === undefined || entry.agentId === filter.agentId) &&
        (filter.threadId === undefined || entry.threadId === filter.threadId) &&
        (filter.turnId === undefined || entry.turnId === filter.turnId) &&
        (filter.source === undefined || entry.source === filter.source) &&
        (filter.kind === undefined || entry.kind === filter.kind),
    );
  };

  const get = (requestId: string): AttentionEntry | undefined =>
    findEntryWithAdapter(requestId)?.entry;

  const agentIdForRequest = (requestId: string): string | undefined => get(requestId)?.agentId;

  const pendingForAgent = (agentId: string): readonly AttentionEntry[] => list({ agentId });

  const hasAttentionFor = (agentId: string): boolean => pendingForAgent(agentId).length > 0;

  const waitsFor = (agentId: string): readonly AgentPersonWait[] => {
    const pending = pendingForAgent(agentId);
    const kinds: AgentPersonWait[] = [];
    if (pending.some((entry) => entry.kind === "approval")) kinds.push("approval");
    if (pending.some((entry) => entry.kind === "prompt" && entry.detached !== true)) {
      kinds.push("answer");
    }
    if (pending.some((entry) => entry.kind === "takeover")) kinds.push("browser");
    return kinds;
  };

  const waitsForUser = (agentId: string, threadId: string): boolean =>
    allEntries().some((entry) => entry.agentId === agentId && entry.threadId === threadId);

  const waitsForPersonInTurn = (agentId: string, turnId: string): boolean =>
    allEntries().some((entry) => {
      if (entry.agentId !== agentId || entry.turnId !== turnId) return false;
      if (entry.kind === "approval") return true;
      return entry.detached !== true && entry.autoAnswer !== true && entry.subagent !== true;
    });

  const hasAttentionForTurn = (threadId: string, turnId: string): boolean =>
    allEntries().some(
      (entry) =>
        entry.threadId === threadId &&
        entry.turnId === turnId &&
        (entry.kind === "approval" || entry.detached !== true),
    );

  const hasDetachedQuestionHoldingRestart = (nowMs = clock.currentTimeMillisUnsafe()): boolean =>
    allEntries().some(
      (entry) =>
        entry.kind === "prompt" &&
        entry.detached === true &&
        entry.detachedAtMs !== undefined &&
        nowMs - entry.detachedAtMs < DETACHED_QUESTION_RESTART_HOLD_MS,
    );

  const runtimeAttention = (): RuntimeAttentionSummary => {
    const items = allEntries();
    const prompts = items.filter((entry) => entry.kind === "prompt");
    const approvals = items.filter((entry) => entry.kind === "approval");
    const takeovers = items.filter((entry) => entry.kind === "takeover");
    const attentionComplete =
      prompts.length + approvals.length + takeovers.length <= AGENT_RUNTIME_ATTENTION_LIMIT;
    let remaining = AGENT_RUNTIME_ATTENTION_LIMIT;
    const pendingPrompts = prompts.slice(0, remaining);
    remaining -= pendingPrompts.length;
    const pendingApprovals = approvals.slice(0, remaining);
    remaining -= pendingApprovals.length;
    const pendingBrowserTakeovers = takeovers.slice(0, remaining);
    return {
      attentionComplete,
      pendingPrompts,
      pendingApprovals,
      pendingBrowserTakeovers,
    };
  };

  const resolve = Effect.fn("AttentionRegistry.resolve")(function* (
    requestId: string,
    answer: unknown,
    responder?: AttentionResponder,
  ): Effect.fn.Return<
    AttentionEntry,
    InactiveAttentionRequest | ForbiddenAttentionAnswer | AttentionResolveError
  > {
    if (resolvingIds.has(requestId)) {
      return yield* new InactiveAttentionRequest({ requestId });
    }
    const found = findEntryWithAdapter(requestId);
    if (!found) {
      return yield* new InactiveAttentionRequest({ requestId });
    }
    const denial = checkResponderAllowed(found.entry, responder);
    if (denial) {
      return yield* denial;
    }

    resolvingIds.add(requestId);
    try {
      const directEntry = direct.get(requestId);
      if (directEntry) {
        if (directEntry.resolve) {
          yield* directEntry.resolve(answer, responder).pipe(
            Effect.mapError((cause) => {
              if (isInactiveAttentionRequest(cause) || isForbiddenAttentionAnswer(cause)) {
                return cause;
              }
              return new AttentionResolveError({
                requestId,
                source: found.entry.source,
                cause,
              });
            }),
          );
        }
        direct.delete(requestId);
      } else if (found.adapter?.resolve) {
        yield* found.adapter.resolve(requestId, answer, responder).pipe(
          Effect.mapError((cause) => {
            if (isInactiveAttentionRequest(cause) || isForbiddenAttentionAnswer(cause)) {
              return cause;
            }
            return new AttentionResolveError({
              requestId,
              source: found.entry.source,
              cause,
            });
          }),
        );
      }
      hooks?.onResolved?.(found.entry, answer, responder);
      hooks?.onChanged?.();
      return found.entry;
    } finally {
      resolvingIds.delete(requestId);
    }
  });

  const clearForTurn = (threadId: string, turnId: string): number => {
    let removed = 0;
    for (const [id, { entry }] of direct) {
      if (entry.threadId === threadId && entry.turnId === turnId && entry.detached !== true) {
        direct.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) hooks?.onChanged?.();
    return removed;
  };

  const clearForAgent = (agentId: string): number => {
    let removed = 0;
    for (const [id, { entry }] of direct) {
      if (entry.agentId === agentId) {
        direct.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) hooks?.onChanged?.();
    return removed;
  };

  const buildQueue = (sources: AttentionQueueInput): readonly AttentionQueueItem[] => {
    const contexts = new Map(
      sources.agents.map((agent) => [
        agent.id,
        { mainThreadId: agent.threadId, tasks: sources.tasks(agent.id) },
      ]),
    );
    const pending = allEntries();
    const waits: AttentionQueueItem[] = [];
    const waitingThreads = new Set<string>();

    for (const entry of pending) {
      const ctx = contexts.get(entry.agentId);
      if (!ctx) continue;
      if (entry.threadId !== null) {
        waitingThreads.add(`${entry.agentId}:${entry.threadId}`);
      }
      const task =
        entry.threadId === null || entry.threadId === ctx.mainThreadId
          ? undefined
          : ctx.tasks.find((candidate) => candidate.threadId === entry.threadId);
      const queueKind: AttentionQueueKind =
        entry.kind === "prompt" ? "question" : entry.kind === "takeover" ? "takeover" : "approval";
      waits.push({
        id: `${entry.kind}:${entry.agentId}:${entry.requestId}`,
        kind: queueKind,
        agentId: entry.agentId,
        taskId: task?.id ?? null,
        messageId: null,
        title: clipText(entry.title, ATTENTION_QUEUE_TITLE_LIMIT),
        summary: clipText(entry.summary, ATTENTION_QUEUE_SUMMARY_LIMIT),
        pictures: [],
        updatedAt: task?.updatedAt ?? entry.createdAt ?? null,
      });
    }

    waits.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));

    const candidates = [...contexts.values()]
      .flatMap((ctx) =>
        ctx.tasks.filter(
          (task) =>
            task.state === "idle" &&
            task.outcome !== null &&
            !waitingThreads.has(`${task.agentId}:${task.threadId}`),
        ),
      )
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));

    const threads: AttentionQueueItem[] = [];
    for (const task of candidates) {
      if (waits.length + threads.length >= ATTENTION_QUEUE_ITEM_LIMIT) break;
      if (!sources.unread(task)) continue;
      const failed = task.outcome === "failed";
      const reply = sources.latestReply(task.agentId, task.threadId);
      const replyText = reply ? clipText(reply.text, ATTENTION_QUEUE_SUMMARY_LIMIT) : "";
      const errorText = task.error ? clipText(task.error, ATTENTION_QUEUE_SUMMARY_LIMIT) : "";
      threads.push({
        id: `thread:${task.id}`,
        kind: failed ? "failed" : "reply",
        agentId: task.agentId,
        taskId: task.id,
        messageId: reply?.id ?? null,
        title: clipText(task.title, ATTENTION_QUEUE_TITLE_LIMIT),
        summary:
          (failed && errorText) ||
          replyText ||
          clipText(task.progress ?? "", ATTENTION_QUEUE_SUMMARY_LIMIT),
        pictures: (reply?.pictures ?? []).slice(0, ATTENTION_QUEUE_PICTURE_LIMIT),
        updatedAt: task.updatedAt,
      });
    }

    return [...waits, ...threads].slice(0, ATTENTION_QUEUE_ITEM_LIMIT);
  };

  return {
    register,
    unregister,
    attachSource,
    list,
    get,
    agentIdForRequest,
    pendingForAgent,
    hasAttentionFor,
    waitsFor,
    waitsForUser,
    waitsForPersonInTurn,
    hasAttentionForTurn,
    hasDetachedQuestionHoldingRestart,
    runtimeAttention,
    resolve,
    clearForTurn,
    clearForAgent,
    buildQueue,
  };
});
