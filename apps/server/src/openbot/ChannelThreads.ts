// Channel turns as threads, the way `WorkflowAgentThreads` runs workflow steps: ids derive from a
// key, so a start asked for again after a crash finds the turn it already started.
import type { ConversationMessage, LocalAttentionRequest } from "@t3tools/openbot-vendor";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OPENBOT_ID_PREFIX, isOpenBotWorkThreadId } from "@t3tools/contracts/openbot";
import {
  IDLE_COMPACTION_TEXT,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { PreviewTakeover } from "@t3tools/contracts/preview";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type { BotUsageLimits } from "./BotUsageLimits.ts";
import type { BotProfile } from "./BotRegistry.ts";
import { readLocalAttention, releaseChannelQuestions } from "./channelQuestions.ts";

export class ChannelThreadError extends Schema.TaggedError<ChannelThreadError>()(
  "ChannelThreadError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** An assistant message of a channel turn, as the channel layer reads replies. */
export interface TurnMessage {
  readonly id: string;
  readonly turnId: string;
  readonly text: string;
  readonly createdAt: string;
  readonly streaming: boolean;
  /** Role of the assistant's text in the provider turn. */
  readonly phase?: "commentary" | "partial_answer" | "final_answer" | undefined;
}

export interface TurnEnd {
  readonly status: "completed" | "failed" | "interrupted";
  readonly messages: ReadonlyArray<TurnMessage>;
  /** Set when the turn failed at its model's usage limit; `resetAt` when the provider named it. */
  readonly usageLimit: {
    readonly resetAt: string | null;
    readonly selection: ModelSelection;
  } | null;
}

/** The provider conversation a thread continues, as far as a channel's history is concerned. */
export interface ThreadSession {
  /** Changes when the thread moves to another provider conversation or compacts its context. */
  readonly key: string;
  readonly instanceId: string;
  /** What the model can read of the conversation, when a turn reported it. */
  readonly contextTokens: number | null;
}

export interface ChannelTurn {
  readonly threadId: string;
  readonly turnId: string;
}

export interface BotChatMessage {
  readonly id: MessageId;
  readonly author: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
  readonly completed: boolean;
  readonly runId?: string | null;
}

const SOFT_DELETED_PLACEHOLDERS = new Set(["[deleted]", "[message deleted]"]);

export interface BotDmSearchHit {
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly messageId: string;
  readonly turnId?: string;
  readonly author: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export class ChannelThreads extends Context.Service<
  ChannelThreads,
  {
    readonly chatBoundary: (
      projectId: string,
    ) => Effect.Effect<"busy" | null | { threadId: ThreadId; runId: RunId }, ChannelThreadError>;
    readonly localAttention: (
      projectId: string,
      takeovers: ReadonlyArray<Pick<PreviewTakeover, "threadId" | "requestId">>,
    ) => Effect.Effect<ReadonlyArray<LocalAttentionRequest>, ChannelThreadError>;
    /** Select the bot's own chat or its separate scheduled conversation. */
    readonly routineChats: (
      projectId: string,
      routineId: string | null,
      runIn: "chat" | "thread",
    ) => Effect.Effect<
      {
        readonly threadId: string | undefined;
        readonly prefix: string;
        readonly available: ReadonlySet<string>;
      },
      ChannelThreadError
    >;
    /** Newest eligible targets in the active DM, excluding this run's instructions for a quote. */
    readonly chatTargets: (
      projectId: string,
      threadId: ThreadId,
      runId: string,
      quote?: string,
    ) => Effect.Effect<readonly MessageId[], ChannelThreadError>;
    readonly chatMessages: (
      projectId: string | null,
      threadId: ThreadId,
      ids: readonly MessageId[] | "latest",
      options?: {
        readonly includeWorkThreads?: boolean;
        readonly limit?: number;
        readonly deletedMessageIds?: ReadonlySet<string>;
      },
    ) => Effect.Effect<
      {
        title: string;
        messages: readonly BotChatMessage[];
        activeRunId?: string | null;
      } | null,
      ChannelThreadError
    >;
    /** Start the delivery's turn. The same `key` is the same turn, however often it is asked for. */
    readonly start: (input: {
      readonly key: string;
      /** The bot's thread for this channel, once it has one. */
      readonly thread: string | undefined;
      /** Names the thread a first turn creates, so a retried first start finds it. */
      readonly threadKey: string;
      readonly teammateMessage?: boolean;
      /** Scheduled work belongs in the bot chat unless the owner chose a separate routine thread. */
      readonly routine?: {
        readonly deliveryId: string;
        readonly id: string;
        readonly runIn: "chat" | "thread";
      };
      readonly localScript?: true;
      readonly reactionTo?: BotChatMessage;
      readonly bot: BotProfile;
      /**
       * The bot's own model, or a backup while its own is at its usage limit. Null keeps the
       * existing thread's model; a new thread needs one.
       */
      readonly modelSelection: ModelSelection | null;
      readonly title: string;
      readonly prompt: string;
      /** The files of the message the turn answers, already in T3's attachment store. */
      readonly attachments: ReadonlyArray<ChatAttachment>;
      /** Invoked with the resolved T3 thread ID right before launching a new thread. */
      readonly onThreadId?: (threadId: string) => void;
    }) => Effect.Effect<ChannelTurn, ChannelThreadError>;
    readonly wait: (turn: ChannelTurn) => Effect.Effect<TurnEnd, ChannelThreadError>;
    readonly botChatProject: (
      threadId: ThreadId,
    ) => Effect.Effect<ProjectId | null, ChannelThreadError>;
    readonly reviewChat: (
      threadId: ThreadId,
      projectId: string,
      deletedMessageIds?: ReadonlySet<string>,
    ) => Effect.Effect<readonly ConversationMessage[] | null, ChannelThreadError>;
    readonly resumeLimitedChat: (
      run: { readonly threadId: ThreadId; readonly id: string },
      limits: Pick<BotUsageLimits, "continueChat">,
    ) => Effect.Effect<void, ChannelThreadError>;
    readonly finishedRuns: Stream.Stream<
      {
        readonly id: string;
        readonly status: string;
        readonly threadId: ThreadId;
        readonly userMessageId?: string;
      },
      ChannelThreadError
    >;
    readonly isThreadOpen: (threadId: string) => Effect.Effect<boolean, ChannelThreadError>;
    readonly updates: Stream.Stream<OrchestrationV2TurnItem, ChannelThreadError>;
    readonly releaseQuestions: (turn: ChannelTurn) => Effect.Effect<void, ChannelThreadError>;
    readonly session: (threadId: string) => Effect.Effect<ThreadSession, ChannelThreadError>;
    /** The channel runs a limited turn again itself, so T3 must not also resume it. */
    readonly keepLimitedTurn: (input: {
      readonly turn: ChannelTurn;
      readonly resetAt: string;
    }) => Effect.Effect<void, ChannelThreadError>;
    /** Every assistant message on the thread, for snapshots after a restart. */
    readonly read: (
      threadId: string,
      turnId?: string,
    ) => Effect.Effect<ReadonlyArray<TurnMessage>, ChannelThreadError>;
    readonly interrupt: (turn: ChannelTurn) => Effect.Effect<void, ChannelThreadError>;
    /** Whether the thread runs a turn now, channel turn or not. */
    readonly busy: (threadId: string) => Effect.Effect<boolean, ChannelThreadError>;
    /** Ask the thread's provider to compact its context, after anything queued. */
    readonly compact: (input: {
      readonly key: string;
      readonly threadId: string;
    }) => Effect.Effect<void, ChannelThreadError>;
    /** Delete the thread with its history; a thread already gone is fine. */
    readonly remove: (threadId: string) => Effect.Effect<void, ChannelThreadError>;
    /** Send a correction into the thread's running turn; `rejected` when no turn runs. */
    readonly steer: (input: {
      readonly key: string;
      readonly threadId: string;
      readonly text: string;
    }) => Effect.Effect<"accepted" | "rejected" | "uncertain", ChannelThreadError>;
    readonly startCodeScreenAsk?: (input: {
      readonly prompt: string;
      readonly botProjectIds: ReadonlySet<string>;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }) => Effect.Effect<{ readonly threadId: string; readonly turnId: string }, ChannelThreadError>;
    readonly searchBotDms?: (input: {
      readonly projectId: string;
      readonly query: string;
      readonly limit?: number;
      readonly deletedMessageIds?: ReadonlySet<string>;
    }) => Effect.Effect<ReadonlyArray<BotDmSearchHit>, ChannelThreadError>;
  }
>()("t3/openbot/ChannelThreads") {}

const WAIT_SLICE_MS = 10 * 60_000;

const failed = (reason: string) => (cause: unknown) =>
  new ChannelThreadError({
    reason: `${reason}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const turnMessage = (message: {
  readonly id: string;
  readonly runId: string | null;
  readonly text: string;
  readonly createdAt: DateTime.Utc;
  readonly streaming: boolean;
}): TurnMessage => ({
  id: message.id,
  turnId: message.runId ?? "",
  text: message.text,
  createdAt: DateTime.formatIso(message.createdAt),
  streaming: message.streaming,
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const activeWaits = new Set<string>();
  const stoppedTurns = new Set<string>();

  const idOf = Effect.fn("ChannelThreads.idOf")(function* (key: string) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(key))
      .pipe(Effect.mapError(failed("Could not derive the turn's id")));
    return `${OPENBOT_ID_PREFIX}${Hex.encode(hash)}`;
  });

  const shellOf = Effect.fn("ChannelThreads.shellOf")(function* (threadId: string) {
    const shell = yield* threads
      .getThreadShell(ThreadId.make(threadId))
      .pipe(Effect.mapError(failed("Could not read the thread")));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new ChannelThreadError({ reason: `Thread ${threadId} no longer exists.` });
    }
    return shell;
  });

  const assistantMessages = (threadId: string, runIds: ReadonlyArray<string> | undefined) =>
    threads
      .getThreadRecords(ThreadId.make(threadId), ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        turnItemTypes: ["assistant_message"],
        ...(runIds === undefined
          ? {}
          : {
              messageRunIds: runIds as ReadonlyArray<RunId>,
              turnItemRunIds: runIds as ReadonlyArray<RunId>,
            }),
      })
      .pipe(
        Effect.map((records) => {
          const phases = new Map(
            records.turnItems.flatMap((item) =>
              item.type === "assistant_message" ? [[item.messageId, item.phase] as const] : [],
            ),
          );
          return records.messages.map((message) => ({
            ...turnMessage(message),
            phase: phases.get(message.id),
          }));
        }),
        Effect.mapError(failed("Could not read the thread's replies")),
      );

  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const routineChats = Effect.fn("ChannelThreads.routineChats")(function* (
    projectId: string,
    routineId: string | null,
    runIn: "chat" | "thread",
  ) {
    const separate = runIn == "thread" && routineId != null;
    const prefix = separate ? "routine-" + (yield* idOf(routineId)).slice(-24) + "-" : "chat-";
    const choices = yield* threads
      .listProjectThreads({ projectId: ProjectId.make(projectId), includeSubagents: false })
      .pipe(Effect.mapError(failed("Could not find the bot's routine chat.")));
    const available = choices.filter(
      (row) =>
        !isOpenBotWorkThreadId(row.id) && !row.id.startsWith("inbox-") && !row.lineage.workflowStep,
    );
    const threadId = available.find((row) =>
      separate
        ? row.id.startsWith(prefix)
        : !row.id.startsWith("routine-") && row.settledOverride != "settled",
    )?.id;
    return { prefix, threadId, available: new Set<string>(available.map((row) => row.id)) };
  });

  return ChannelThreads.of({
    chatBoundary: Effect.fn("ChannelThreads.chatBoundary")(function* (projectId) {
      const { threadId } = yield* routineChats(projectId, null, "chat");
      if (!threadId) return null;
      const thread = ThreadId.make(threadId);
      const records = yield* threads
        .getThreadRecords(thread, ["runs", "runtimeRequests"], {
          recentCommandRuns: { keepRunIds: [] },
          runtimeRequestStatuses: ["pending"],
        })
        .pipe(Effect.mapError(failed("Could not check the current bot chat.")));
      if (
        records.thread.projectId != projectId ||
        records.thread.archivedAt != null ||
        records.thread.deletedAt != null
      )
        return "busy" as const;
      if (
        records.runtimeRequests.length ||
        records.runs.some(
          (run) =>
            run.status == "queued" ||
            run.status == "starting" ||
            run.status == "preparing" ||
            run.status == "running" ||
            run.status == "waiting",
        )
      )
        return "busy" as const;
      const latest = latestExecutedRun(records.runs);
      return latest ? { threadId: thread, runId: latest.id } : null;
    }),
    localAttention: Effect.fn("ChannelThreads.localAttention")((projectId, takeovers) =>
      readLocalAttention(threads, ProjectId.make(projectId), takeovers).pipe(
        Effect.mapError(failed("Could not read the bot’s pending requests.")),
      ),
    ),
    routineChats,
    chatTargets: Effect.fn("ChannelThreads.chatTargets")(
      function* (projectId, threadId, runId, quote) {
        if (isOpenBotWorkThreadId(threadId)) return [];
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the bot's conversation.")));
        if (
          !shell ||
          shell.deletedAt != null ||
          shell.projectId != projectId ||
          shell.activeRunId != runId
        )
          return [];
        const records = yield* threads
          .getThreadRecords(
            threadId,
            ["messages"],
            quote ? {} : { messageRunIds: [RunId.make(runId)] },
          )
          .pipe(Effect.mapError(failed("Could not load messages.")));
        const targets: MessageId[] = [];
        for (let i = records.messages.length - 1; i >= 0; i--) {
          const item = records.messages[i]!;
          if (item.streaming || item.role == "system") continue;
          const current = item.role == "user" && item.runId == runId;
          if (!quote) {
            if (current && item.createdBy == "user") return [item.id];
          } else if (!current && item.text.includes(quote)) {
            targets.push(item.id);
            if (targets.length == 20) break;
          }
        }
        return targets;
      },
    ),
    chatMessages: Effect.fn("ChannelThreads.chatMessages")(
      function* (projectId, threadId, ids, options) {
        if (!options?.includeWorkThreads && isOpenBotWorkThreadId(threadId)) return null;
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the bot's conversation.")));
        if (
          !shell ||
          shell.deletedAt != null ||
          (projectId !== null && shell.projectId != projectId)
        )
          return null;
        const limit = options?.limit ?? 60;
        const messages: BotChatMessage[] = [];
        if (ids.length) {
          const recentMessageLimit =
            options?.deletedMessageIds && options.deletedMessageIds.size > 0
              ? Math.min(250, limit + options.deletedMessageIds.size + 20)
              : limit;
          const records = yield* threads
            .getThreadRecords(
              threadId,
              ["messages"],
              ids == "latest" ? { recentMessageLimit } : { messageIds: ids },
            )
            .pipe(Effect.mapError(failed("Could not load messages.")));
          const runs = records.messages.flatMap((item) =>
            item.role == "assistant" && item.runId ? [item.runId] : [],
          );
          const completed = new Set<RunId>();
          const quiet = new Set<RunId>();
          if (runs.length) {
            const result = yield* threads
              .getThreadRecords(threadId, ["runs"], { runIds: runs })
              .pipe(Effect.mapError(failed("Could not load message status.")));
            for (const run of result.runs) {
              if (run.status != "completed") continue;
              if (run.openbotNoUpdate) quiet.add(run.id);
              completed.add(run.id);
            }
          }
          for (const item of records.messages) {
            if (item.streaming || item.role == "system") continue;
            if (options?.deletedMessageIds?.has(item.id)) continue;
            if ("deletedAt" in item && (item as { deletedAt?: unknown }).deletedAt != null)
              continue;
            if (
              item.role == "assistant" &&
              item.runId &&
              quiet.has(item.runId) &&
              !item.attachments.length
            )
              continue;
            const text = item.text.trim();
            if (SOFT_DELETED_PLACEHOLDERS.has(text.toLowerCase())) continue;
            messages.push({
              id: item.id,
              author: item.role,
              createdAt: DateTime.formatIso(item.createdAt),
              text: text.length ? text : item.attachments.map((file) => file.name).join(", "),
              completed: item.runId != null && completed.has(item.runId),
              runId: item.runId ?? null,
            });
          }
        }
        return {
          title: shell.title,
          messages: ids == "latest" ? messages.slice(-limit) : messages,
          activeRunId: shell.activeRunId ?? null,
        };
      },
    ),
    searchBotDms: Effect.fn("ChannelThreads.searchBotDms")(function* (input) {
      const needle = input.query.trim().toLowerCase();
      if (needle.length === 0) return [];
      const cap = Math.max(1, Math.min(input.limit ?? 100, 250));
      const choices = yield* threads
        .listProjectThreads({ projectId: ProjectId.make(input.projectId), includeSubagents: false })
        .pipe(Effect.mapError(failed("Could not list bot conversations.")));
      const dmThreads = choices
        .filter(
          (row) =>
            !isOpenBotWorkThreadId(row.id) &&
            !row.id.startsWith("inbox-") &&
            !row.id.startsWith("routine-") &&
            !row.lineage.workflowStep,
        )
        .slice(0, 50);
      const hits: BotDmSearchHit[] = [];
      for (const row of dmThreads) {
        const records = yield* threads
          .getThreadRecords(row.id, ["messages"], { recentMessageLimit: 200 })
          .pipe(Effect.orElseSucceed(() => null));
        if (!records) continue;
        for (const item of records.messages) {
          if (item.streaming || item.role === "system") continue;
          if (input.deletedMessageIds?.has(item.id)) continue;
          const trimmed = item.text.trim();
          if (!trimmed || SOFT_DELETED_PLACEHOLDERS.has(trimmed.toLowerCase())) continue;
          if (!trimmed.toLowerCase().includes(needle)) continue;
          hits.push({
            threadId: row.id,
            threadTitle: row.title,
            messageId: item.id,
            ...(item.runId ? { turnId: item.runId } : {}),
            author: item.role,
            text: trimmed,
            createdAt: DateTime.formatIso(item.createdAt),
          });
        }
      }
      hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return hits.slice(0, cap);
    }),
    botChatProject: Effect.fn("ChannelThreads.botChatProject")(function* (threadId) {
      if (isOpenBotWorkThreadId(threadId)) return null;
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the bot's conversation.")));
      return shell && shell.deletedAt == null && shell.archivedAt == null ? shell.projectId : null;
    }),
    reviewChat: Effect.fn("ChannelThreads.reviewChat")(
      function* (threadId, projectId, deletedMessageIds) {
        if (isOpenBotWorkThreadId(threadId)) return null;
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the bot's conversation.")));
        if (
          !shell ||
          shell.projectId != projectId ||
          shell.deletedAt != null ||
          shell.archivedAt != null ||
          shell.activeRunId
        )
          return null;
        const page = yield* threads
          .getTimelinePage(threadId, {
            view: "messages",
            limit: 200,
            beforePosition: Number.POSITIVE_INFINITY,
          })
          .pipe(Effect.mapError(failed("Could not read recent messages.")));
        const ids = page.items.flatMap(({ sourceThreadId, item }) =>
          sourceThreadId == threadId &&
          (item.type == "user_message" ||
            (item.type == "assistant_message" &&
              item.phase != "commentary" &&
              item.status == "completed"))
            ? [item.messageId]
            : [],
        );
        if (!ids.length) return [];
        const records = yield* threads
          .getThreadRecords(threadId, ["messages"], { messageIds: ids })
          .pipe(Effect.mapError(failed("Could not read recent messages.")));
        const byId = new Map(records.messages.map((item) => [item.id, item]));
        const messages: ConversationMessage[] = [];
        for (const id of ids) {
          if (deletedMessageIds?.has(id)) continue;
          const item = byId.get(id);
          if (
            !item ||
            item.streaming ||
            item.role == "system" ||
            (item.role == "user" && item.createdBy != "user")
          )
            continue;
          if ("deletedAt" in item && (item as { deletedAt?: unknown }).deletedAt != null) continue;
          if (SOFT_DELETED_PLACEHOLDERS.has(item.text.trim().toLowerCase())) continue;
          messages.push({
            id,
            turnId: item.runId ?? undefined,
            author: item.role,
            createdAt: DateTime.formatIso(item.createdAt),
            status: "completed",
            text: item.text,
          });
        }
        return messages;
      },
    ),
    resumeLimitedChat: Effect.fn("ChannelThreads.resumeLimitedChat")(function* (run, limits) {
      if (isOpenBotWorkThreadId(run.threadId)) return;
      const shell = yield* threads
        .getThreadShell(run.threadId)
        .pipe(Effect.mapError(failed("Could not read the bot conversation.")));
      if (
        !shell ||
        shell.status != "failed" ||
        shell.lastErrorClass != "usage_limit" ||
        shell.latestRunId != run.id ||
        shell.archivedAt != null ||
        shell.deletedAt != null ||
        shell.settledOverride == "settled" ||
        shell.pendingRuntimeRequest ||
        shell.latestRunStopRequested ||
        shell.workflowRun ||
        shell.delegatedFrom ||
        shell.snoozedUntil ||
        (shell.limitRecovery?.runId == run.id && !shell.limitRecovery.autoResume)
      )
        return;
      const modelSelection = limits.continueChat(
        shell.projectId,
        shell.modelSelection,
        shell.usageLimitResetAt ?? null,
      );
      if (!modelSelection) return;
      // The orchestrator rechecks that this failed run is still the latest before switching accounts.
      const id = `openbot:limit-switch:${shell.id}:${run.id}`;
      yield* threads
        .dispatch({
          type: "message.dispatch",
          threadId: shell.id,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          manualContinuationOfRunId: shell.latestRunId,
          modelSelection,
          text: "",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(failed("Could not continue the bot conversation on another account.")),
        );
    }),
    finishedRuns: Stream.suspend(() => threads.streamDomainEvents).pipe(
      Stream.filter((event) => event.type == "run.updated"),
      Stream.map((event) => event.payload),
      // Mailbox delivery already owns retries, even when a routine runs in a direct chat.
      // Idle compactions are internal cache maintenance, never a wake reply or user turn.
      Stream.filter(
        (run) =>
          !run.userMessageId.startsWith(OPENBOT_ID_PREFIX) &&
          !run.userMessageId.startsWith("idle-compact:"),
      ),
      Stream.filter(
        (run) =>
          run.status == "completed" ||
          run.status == "failed" ||
          run.status == "cancelled" ||
          run.status == "interrupted",
      ),
      Stream.mapError(failed("Could not follow bot memory changes")),
    ),
    isThreadOpen: Effect.fn("ChannelThreads.isThreadOpen")(function* (threadId) {
      if (threadId.length === 0) return false;
      const shell = yield* threads
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.mapError(failed("Could not read the thread")));
      return shell !== null && shell.deletedAt === null && shell.archivedAt === null;
    }),
    updates: Stream.suspend(() => threads.streamDomainEvents).pipe(
      Stream.filter((event) => event.type === "turn-item.updated"),
      Stream.filter((event) => isOpenBotWorkThreadId(event.threadId)),
      Stream.map((event) => event.payload),
      Stream.mapError(failed("Could not follow channel turns")),
    ),
    releaseQuestions: Effect.fn("ChannelThreads.releaseQuestions")((turn) =>
      releaseChannelQuestions(threads, turn).pipe(
        Effect.mapError(failed("Could not release channel questions")),
      ),
    ),
    start: Effect.fn("ChannelThreads.start")(function* (input) {
      const id = yield* idOf(input.key);
      const commandId = CommandId.make(id);
      const messageId = MessageId.make(id);
      const routineContext = input.routine
        ? {
            context: {
              version: 1 as const,
              records: [],
              openbotRoutineDeliveryId: input.routine.deliveryId,
            },
          }
        : {};
      let threadId = input.thread;
      let prefix = input.teammateMessage ? "inbox-" : "";
      if ((input.routine || input.localScript) && !threadId) {
        const destination = yield* routineChats(
          input.bot.projectId,
          input.routine?.id ?? null,
          input.routine?.runIn ?? "chat",
        );
        prefix = destination.prefix;
        threadId = destination.threadId;
      }
      if (threadId !== undefined) {
        const shell = yield* shellOf(threadId);
        if (shell.projectId != input.bot.projectId)
          return yield* new ChannelThreadError({
            reason: "This conversation belongs to a different bot.",
          });
        const reply = input.reactionTo;
        const quote = reply?.text.slice(0, ASSISTANT_CITATION_MAX_TEXT_LENGTH);
        const text =
          reply && quote
            ? serializeAssistantCitation({
                version: 1,
                environmentId,
                threadId: shell.id,
                messageId: reply.id,
                text: quote,
                start: 0,
                end: quote.length,
                prefix: "",
                suffix: "",
              }) +
              " " +
              input.prompt
            : input.prompt;
        const sent = yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId: shell.id,
            messageId,
            text,
            ...routineContext,
            attachments: input.attachments,
            ...(input.modelSelection === null ? {} : { modelSelection: input.modelSelection }),
            mode: "queue",
            createdBy: reply ? "user" : "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failed("Could not send to the bot's thread")));
        return { threadId: shell.id, turnId: sent.run.id };
      }
      const modelSelection = input.modelSelection;
      if (modelSelection === null) {
        return yield* new ChannelThreadError({
          reason: `${input.bot.name} has no model. Choose one in its settings.`,
        });
      }
      const newThreadId = ThreadId.make(prefix + (yield* idOf(input.threadKey)));
      input.onThreadId?.(newThreadId);
      const launched = yield* launches
        .launch({
          commandId,
          threadId: newThreadId,
          projectId: ProjectId.make(input.bot.projectId),
          title: input.title,
          titleRenamed: true,
          modelSelection,
          runtimeMode: input.bot.runtimeMode,
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: input.prompt,
            attachments: input.attachments,
            ...routineContext,
          },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed("Could not start the bot's thread")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId == messageId,
      );
      if (run === undefined) {
        return yield* new ChannelThreadError({
          reason: `Thread ${launched.threadId} started without a turn for the channel's message.`,
        });
      }
      return { threadId: launched.threadId, turnId: run.id };
    }),
    wait: Effect.fn("ChannelThreads.wait")(function* (turn) {
      activeWaits.add(turn.turnId);
      return yield* Effect.gen(function* () {
        const shell = yield* shellOf(turn.threadId);
        while (true) {
          const waited = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId: shell.id,
              runId: turn.turnId as RunId,
              untilDelegatedWorkSettled: true,
              timeoutMs: WAIT_SLICE_MS,
            })
            .pipe(Effect.mapError(failed("Could not wait for the turn")));
          if (waited.timedOut || waited.run === null) continue;
          const finalRun = waited.resultRun ?? waited.run;
          const finalShell =
            finalRun.status === "failed" || finalRun.status === "completed"
              ? yield* shellOf(turn.threadId)
              : null;
          const stoppedWhileWaiting =
            finalRun.status === "completed" &&
            (stoppedTurns.has(turn.turnId) ||
              (finalShell !== null &&
                finalShell.latestRunId === finalRun.id &&
                finalShell.latestRunStopRequested === true));
          const status = stoppedWhileWaiting ? "interrupted" : finalRun.status;
          // A restart, steer, or background wake answers the turn from another run; the channel still sees one turn.
          const runIds = [
            ...new Set([turn.turnId, waited.run.id, finalRun.id, ...(waited.settledRunIds ?? [])]),
          ];
          const replies = yield* assistantMessages(turn.threadId, runIds);
          return {
            usageLimit:
              status === "failed" && finalShell?.lastErrorClass == "usage_limit"
                ? {
                    resetAt: finalShell.usageLimitResetAt ?? null,
                    selection: finalShell.modelSelection,
                  }
                : null,
            status:
              status == "completed"
                ? ("completed" as const)
                : status == "failed"
                  ? ("failed" as const)
                  : ("interrupted" as const),
            messages: replies.map((message) => ({ ...message, turnId: turn.turnId })),
          };
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            activeWaits.delete(turn.turnId);
            stoppedTurns.delete(turn.turnId);
          }),
        ),
      );
    }),
    session: Effect.fn("ChannelThreads.session")(function* (threadId) {
      const shell = yield* shellOf(threadId);
      const records = yield* threads
        .getThreadRecords(shell.id, ["turnItems", "providerTurns", "providerThreads"], {
          turnItemTypes: ["compaction"],
          latestProviderTurnUsageOnly: true,
        })
        .pipe(Effect.mapError(failed("Could not read the thread's context")));
      const providerThreads = records.providerThreads ?? [];
      const activeProviderThread =
        shell.activeProviderThreadId !== null
          ? providerThreads.find((candidate) => candidate.id === shell.activeProviderThreadId)
          : providerThreads[0];
      return {
        key: `${shell.id}|${shell.activeProviderThreadId ?? ""}|${records.turnItems.length}`,
        instanceId: shell.modelSelection.instanceId,
        contextTokens:
          records.providerTurns[0]?.tokenUsage?.maxTokens ??
          activeProviderThread?.contextUsage?.maxTokens ??
          null,
      };
    }),
    keepLimitedTurn: Effect.fn("ChannelThreads.keepLimitedTurn")(function* ({ turn, resetAt }) {
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`openbot:limit-kept:${turn.threadId}:${turn.turnId}`),
          threadId: ThreadId.make(turn.threadId),
          limitRecovery: { runId: turn.turnId as RunId, resetAt, autoResume: false },
        })
        .pipe(Effect.mapError(failed("Could not keep T3 from resuming the limited turn")));
    }),
    read: Effect.fn("ChannelThreads.read")(function* (threadId, turnId) {
      if (!turnId) return yield* assistantMessages(threadId, undefined);
      const records = yield* threads
        .getThreadRecords(ThreadId.make(threadId), ["runs"], {
          runIds: [RunId.make(turnId)],
          includeRestartContinuations: true,
        })
        .pipe(Effect.mapError(failed("Could not load message status.")));
      if (!records.runs.length || records.runs.some((run) => run.openbotNoUpdate)) return [];
      const replies = yield* assistantMessages(
        threadId,
        records.runs.map((run) => run.id),
      );
      return replies.map((message) => ({ ...message, turnId }));
    }),
    interrupt: Effect.fn("ChannelThreads.interrupt")(function* (turn) {
      const shell = yield* shellOf(turn.threadId);
      if (activeWaits.has(turn.turnId)) stoppedTurns.add(turn.turnId);
      const interruptNonce = yield* random.uuidV4();
      const interrupted = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId: shell.id,
          commandId: CommandId.make(
            `openbot:interrupt:${turn.threadId}:${turn.turnId}:${interruptNonce}`,
          ),
          reason: "Its channel task was stopped",
          runId: turn.turnId as RunId,
          followRestart: true,
        })
        .pipe(Effect.mapError(failed("Could not stop the bot's turn")));
      if (interrupted?.type === "already_terminal" && activeWaits.has(turn.turnId)) {
        const latestShell = yield* shellOf(turn.threadId);
        const ownsLatestRun =
          latestShell.latestRunId === turn.turnId || latestShell.latestRunId === interrupted.run.id;
        let isWakeContinuation = false;
        if (!ownsLatestRun) {
          if (latestShell.latestRunBackgroundWake === true) {
            isWakeContinuation = true;
          } else if (latestShell.latestRunId !== null) {
            const latestRecords = yield* threads
              .getThreadRecords(shell.id, ["runs", "messages"], {
                runIds: [latestShell.latestRunId],
                messageRunIds: [latestShell.latestRunId],
                messageRoles: ["user"],
              })
              .pipe(Effect.orElseSucceed(() => null));
            const latestRun = latestRecords?.runs?.find(
              (candidate) => candidate.id === latestShell.latestRunId,
            );
            const isWakeMessage = (latestRecords?.messages ?? []).some(
              (message) =>
                message.delegatedCompletion !== undefined || message.notification !== undefined,
            );
            isWakeContinuation =
              latestRun !== undefined &&
              !latestRun.userMessageId.startsWith(OPENBOT_ID_PREFIX) &&
              (isWakeMessage || latestRun.restartContinuationOfRunId !== undefined);
          }
        }
        if (ownsLatestRun || isWakeContinuation) {
          const stopNonce = yield* random.uuidV4();
          yield* threads
            .dispatch({
              type: "thread.stop",
              commandId: CommandId.make(
                `openbot:stop:${turn.threadId}:${turn.turnId}:${stopNonce}`,
              ),
              threadId: shell.id,
              reason: "Its channel task was stopped",
            })
            .pipe(Effect.mapError(failed("Could not stop the bot's background work")));
        }
      }
    }),
    busy: Effect.fn("ChannelThreads.busy")(function* (threadId) {
      const shell = yield* threads
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.mapError(failed("Could not read the thread")));
      return (
        shell !== null &&
        shell.deletedAt === null &&
        (shell.activeRunId !== null ||
          backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []))
      );
    }),
    compact: Effect.fn("ChannelThreads.compact")(function* (input) {
      const id = yield* idOf(input.key);
      const shell = yield* shellOf(input.threadId);
      yield* threads
        .sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(id),
          threadId: shell.id,
          messageId: MessageId.make(id),
          text: IDLE_COMPACTION_TEXT,
          attachments: [],
          mode: "queue",
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed("Could not compact the bot's thread")));
    }),
    remove: Effect.fn("ChannelThreads.remove")(function* (threadId) {
      const shell = yield* threads
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null || shell.deletedAt !== null) return;
      yield* threads
        .dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`openbot:delete:${threadId}`),
          threadId: shell.id,
        })
        .pipe(Effect.mapError(failed("Could not delete the bot's thread")));
    }),
    steer: Effect.fn("ChannelThreads.steer")(function* (input) {
      const id = yield* idOf(input.key);
      const shell = yield* shellOf(input.threadId);
      return yield* threads
        .sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(id),
          threadId: shell.id,
          messageId: MessageId.make(id),
          text: input.text,
          attachments: [],
          mode: "steer",
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.map((sent): "accepted" | "uncertain" =>
            sent.delivery == "steered" ? "accepted" : "uncertain",
          ),
          Effect.catchTags({
            ThreadManagementNoSteerableRunError: () => Effect.succeed("rejected" as const),
          }),
          Effect.mapError(failed("Could not steer the bot's turn")),
        );
    }),
    startCodeScreenAsk: Effect.fn("ChannelThreads.startCodeScreenAsk")(function* (input) {
      const shells = yield* threads
        .listActiveShellIndex()
        .pipe(Effect.mapError(failed("Could not list code threads")));
      const target = shells.find((shell) => !input.botProjectIds.has(shell.projectId));
      if (!target) {
        return yield* new ChannelThreadError({
          reason: "Open a Code thread first before sending a Screen Ask to Code.",
        });
      }
      const key = `screen-ask:code:${yield* random.uuidV4()}`;
      const id = yield* idOf(key);
      const sent = yield* threads
        .sendToThread({
          projectId: target.projectId,
          commandId: CommandId.make(id),
          threadId: target.id,
          messageId: MessageId.make(id),
          text: input.prompt,
          attachments: [...input.attachments],
          mode: "queue",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed("Could not send Screen Ask to the Code thread")));
      return { threadId: target.id, turnId: sent.run.id };
    }),
  });
});

export const layer = Layer.effect(ChannelThreads, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);
