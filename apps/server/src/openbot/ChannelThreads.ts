// Channel turns as threads, the way `WorkflowAgentThreads` runs workflow steps: ids derive from a
// key, so a start asked for again after a crash finds the turn it already started.
import type { ConversationMessage } from "@t3tools/openbot-vendor";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  type ChatAttachment,
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  CommandId,
  IDLE_COMPACTION_TEXT,
  MessageId,
  type ModelSelection,
  OPENBOT_ID_PREFIX,
  isOpenBotWorkThreadId,
  type OrchestrationV2TurnItem,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type { BotProfile } from "./BotRegistry.ts";
import { releaseChannelQuestions } from "./channelQuestions.ts";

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
}

export class ChannelThreads extends Context.Service<
  ChannelThreads,
  {
    /** Newest eligible targets in the active DM, excluding this run's instructions for a quote. */
    readonly chatTargets: (
      projectId: string,
      threadId: ThreadId,
      runId: string,
      quote?: string,
    ) => Effect.Effect<readonly MessageId[], ChannelThreadError>;
    readonly chatMessages: (
      projectId: string,
      threadId: ThreadId,
      ids: readonly MessageId[] | "latest",
    ) => Effect.Effect<
      {
        title: string;
        messages: readonly BotChatMessage[];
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
    }) => Effect.Effect<ChannelTurn, ChannelThreadError>;
    readonly wait: (turn: ChannelTurn) => Effect.Effect<TurnEnd, ChannelThreadError>;
    readonly botChatProject: (
      threadId: ThreadId,
    ) => Effect.Effect<ProjectId | null, ChannelThreadError>;
    readonly reviewChat: (
      threadId: ThreadId,
      projectId: string,
    ) => Effect.Effect<readonly ConversationMessage[] | null, ChannelThreadError>;
    readonly finishedRuns: Stream.Stream<
      { readonly id: string; readonly status: string; readonly threadId: ThreadId },
      ChannelThreadError
    >;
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
  return ChannelThreads.of({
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
    chatMessages: Effect.fn("ChannelThreads.chatMessages")(function* (projectId, threadId, ids) {
      if (isOpenBotWorkThreadId(threadId)) return null;
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the bot's conversation.")));
      if (!shell || shell.deletedAt != null || shell.projectId != projectId) return null;
      const messages: BotChatMessage[] = [];
      if (ids.length) {
        const records = yield* threads
          .getThreadRecords(
            threadId,
            ["messages"],
            ids == "latest" ? { recentMessageLimit: 50 } : { messageIds: ids },
          )
          .pipe(Effect.mapError(failed("Could not load messages.")));
        const runs = records.messages.flatMap((item) =>
          item.role == "assistant" && item.runId ? [item.runId] : [],
        );
        const completed = new Set<RunId>();
        if (runs.length) {
          const result = yield* threads
            .getThreadRecords(threadId, ["runs"], { runIds: runs })
            .pipe(Effect.mapError(failed("Could not load message status.")));
          for (const run of result.runs) if (run.status == "completed") completed.add(run.id);
        }
        for (const item of records.messages) {
          if (item.streaming || item.role == "system") continue;
          const text = item.text.trim();
          messages.push({
            id: item.id,
            author: item.role,
            createdAt: DateTime.formatIso(item.createdAt),
            text: text.length ? text : item.attachments.map((file) => file.name).join(", "),
            completed: item.runId != null && completed.has(item.runId),
          });
        }
      }
      return { title: shell.title, messages };
    }),
    botChatProject: Effect.fn("ChannelThreads.botChatProject")(function* (threadId) {
      if (isOpenBotWorkThreadId(threadId)) return null;
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the bot's conversation.")));
      return shell && shell.deletedAt == null && shell.archivedAt == null ? shell.projectId : null;
    }),
    reviewChat: Effect.fn("ChannelThreads.reviewChat")(function* (threadId, projectId) {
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
        const item = byId.get(id);
        if (
          !item ||
          item.streaming ||
          item.role == "system" ||
          (item.role == "user" && item.createdBy != "user")
        )
          continue;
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
    }),
    finishedRuns: Stream.suspend(() => threads.streamDomainEvents).pipe(
      Stream.filter((event) => event.type == "run.updated"),
      Stream.map((event) => event.payload),
      Stream.filter(
        (run) =>
          run.status == "completed" ||
          run.status == "failed" ||
          run.status == "cancelled" ||
          run.status == "interrupted",
      ),
      Stream.mapError(failed("Could not follow bot memory changes")),
    ),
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
      if (input.thread !== undefined) {
        const shell = yield* shellOf(input.thread);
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
      const launched = yield* launches
        .launch({
          commandId,
          threadId: ThreadId.make(
            (input.teammateMessage ? "inbox-" : "") + (yield* idOf(input.threadKey)),
          ),
          projectId: ProjectId.make(input.bot.projectId),
          title: input.title,
          titleRenamed: true,
          modelSelection,
          runtimeMode: input.bot.runtimeMode,
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: { messageId, text: input.prompt, attachments: input.attachments },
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
      const shell = yield* shellOf(turn.threadId);
      while (true) {
        const waited = yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId: shell.id,
            runId: turn.turnId as RunId,
            timeoutMs: WAIT_SLICE_MS,
          })
          .pipe(Effect.mapError(failed("Could not wait for the turn")));
        if (waited.timedOut || waited.run === null) continue;
        const status = waited.run.status;
        // A restart or a steer answers the turn from another run; the channel still sees one turn.
        const replies = yield* assistantMessages(turn.threadId, [turn.turnId, waited.run.id]);
        const failedShell = status == "failed" ? yield* shellOf(turn.threadId) : null;
        return {
          usageLimit:
            failedShell?.lastErrorClass == "usage_limit"
              ? {
                  resetAt: failedShell.usageLimitResetAt ?? null,
                  selection: failedShell.modelSelection,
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
    }),
    session: Effect.fn("ChannelThreads.session")(function* (threadId) {
      const shell = yield* shellOf(threadId);
      const records = yield* threads
        .getThreadRecords(shell.id, ["turnItems", "providerTurns"], {
          turnItemTypes: ["compaction"],
          latestProviderTurnUsageOnly: true,
        })
        .pipe(Effect.mapError(failed("Could not read the thread's context")));
      return {
        key: `${shell.id}|${shell.activeProviderThreadId ?? ""}|${records.turnItems.length}`,
        instanceId: shell.modelSelection.instanceId,
        contextTokens: records.providerTurns[0]?.tokenUsage?.maxTokens ?? null,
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
    read: Effect.fn("ChannelThreads.read")(function* (threadId) {
      return yield* assistantMessages(threadId, undefined);
    }),
    interrupt: Effect.fn("ChannelThreads.interrupt")(function* (turn) {
      const shell = yield* shellOf(turn.threadId);
      yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId: shell.id,
          commandId: CommandId.make(`openbot:interrupt:${turn.threadId}:${turn.turnId}`),
          reason: "Its channel task was stopped",
          runId: turn.turnId as RunId,
          followRestart: true,
        })
        .pipe(Effect.mapError(failed("Could not stop the bot's turn")));
    }),
    busy: Effect.fn("ChannelThreads.busy")(function* (threadId) {
      const shell = yield* threads
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.mapError(failed("Could not read the thread")));
      return shell !== null && shell.deletedAt === null && shell.activeRunId !== null;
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
  });
});

export const layer = Layer.effect(ChannelThreads, make);
