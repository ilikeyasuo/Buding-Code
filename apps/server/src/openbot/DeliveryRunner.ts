// OpenBot's drain scheduler for channel lanes: each queued delivery becomes one turn on the
// bot's thread for that channel, and the turn's replies flow back as conversation events.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OPENBOT_ID_PREFIX } from "@t3tools/contracts/openbot";
import { OPENBOT_LOCAL_MEMBER_ID, OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { makeBotMemoryReviews } from "./BotMemoryReviews.ts";
import { recordItemSkillLoads } from "./SkillLoads.ts";
import type { BotProfile } from "./BotRegistry.ts";
import {
  classifyProviderFailureClass,
  isEarlyTransientProviderError,
  isUsageLimitError,
  parseUsageLimitResetAt,
} from "./BotUsageLimits.ts";
import {
  type ChannelOperationError,
  type ConversationSnapshot,
  type DeliveryContext,
  type T3Threads,
  channelFailure,
  isTeammateRequest,
  redactSecrets,
} from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CHANNEL_CONTEXT_CHARACTERS } from "./channelHooks.ts";
import {
  type ChannelThreadError,
  ChannelThreads,
  type ChannelTurn,
  type ThreadSession,
  type TurnMessage,
} from "./ChannelThreads.ts";
import { replyKey, toChatAttachment } from "./BotMessages.ts";
import {
  narrationId,
  normalizeChannelMessageId,
  toConversationSnapshot,
} from "./conversationSnapshot.ts";
import {
  leavesWorkUndone,
  waitsForUser,
  type FinishCheckChatLine,
  type FinishCheckPlan,
  type FinishCheckStep,
} from "./BotApprovalAutomation.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { makeTurnCostEstimator } from "./TurnCostEstimator.ts";

const encodeDirectMessage = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const laneOf = (context: DeliveryContext, runIn: "chat" | "thread") => {
  const { channelId, taskId, delivery } = context;
  if (channelId != null) return `channel:${channelId}`;
  // Before the first launch there is no thread id. Serialize by destination so concurrent arrivals share it.
  if (context.localScript) return "chat";
  if (
    taskId == null &&
    context.senderTaskId !== undefined &&
    delivery.sender.kind === "agent" &&
    delivery.sender.agentId === delivery.recipientAgentId
  ) {
    return "chat";
  }
  if (taskId == null && delivery.sender.kind == "routine") {
    return runIn == "thread" ? `routine:${delivery.sender.routineId}` : "chat";
  }
  return `task:${taskId ?? delivery.id}`;
};

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const reasonOf = (failure: ChannelOperationError | ChannelThreadError) =>
  failure._tag === "ChannelOperationError" ? stated(failure.cause) : failure.reason;
const selectionKeyOf = (selection: ModelSelection) =>
  `${selection.instanceId}\u0000${selection.model}`;
const MAX_PRIOR_RUN_IDS = 256;
const isNoUpdateText = (text: string): boolean => {
  const trimmed = text.trim();
  return trimmed === "[[no-update]]" || trimmed.toLowerCase() === "[silent]";
};

export interface DeliveryRunnerOptions {
  readonly isSafeMode?: () => boolean;
}

export const makeDeliveryRunner = Effect.fn("DeliveryRunner.make")(function* (
  channels: OpenBotChannels["Service"],
  threads: ChannelThreads["Service"],
  options?: DeliveryRunnerOptions,
) {
  const { service, mailbox, bots, database, links, limits, turns } = channels;
  const isSafeModeActive = (): boolean =>
    options?.isSafeMode?.() ?? channels.safeMode?.isActive() ?? false;
  const turnCostEstimator = yield* makeTurnCostEstimator();
  const scope = yield* Effect.scope;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  // The channel layer reads conversations synchronously; T3 threads are read ahead into here.
  const snapshots = new Map<string, ConversationSnapshot>();
  // A progress update only captures the active turn. Merge it into history once on completion.
  const progress = new Map<string, ConversationSnapshot>();
  const lanes = new Map<string, Set<string>>();
  const atCapacity = (agentId: string) =>
    (lanes.get(agentId)?.size ?? 0) >= bots.taskLimit(agentId);
  const starts = new Map<string, { agentId: string; done: Deferred.Deferred<void> }>();
  const clock = yield* Clock.Clock;
  const active = new Map<
    string,
    {
      agentId: string;
      threadId: string;
      turnId: string;
      channelId: string | undefined;
      observedRunIds: Set<string>;
      observedToolSteps: Set<string>;
      toolSteps: Map<string, FinishCheckStep>;
      latestPlan: FinishCheckPlan | null;
      maxTurnsExceeded: boolean;
      startedAt: number;
      followUpUserMessage?: {
        readonly id: string;
        readonly text: string;
        readonly createdAt: string;
        readonly senderMemberId: string;
        readonly replyToMessageId?: string | null;
      };
    }
  >();
  const continuationOriginByDelivery = new Map<string, string>();
  const continuationRequestByOrigin = new Map<string, string>();
  const activeTaskTurns = new Map<
    string,
    {
      readonly taskId: string;
      readonly turnId: string;
    }
  >();
  const priorRunIds = new Map<string, Set<string>>();
  const emptyRetries = new Map<string, Set<string>>();
  const recordPriorRuns = (t3ThreadId: string, runIds: Iterable<string>) => {
    const existing = priorRunIds.get(t3ThreadId) ?? new Set<string>();
    for (const id of runIds) {
      existing.delete(id);
      existing.add(id);
      if (existing.size > MAX_PRIOR_RUN_IDS) {
        const oldest = existing.values().next().value;
        if (oldest !== undefined) existing.delete(oldest);
      }
    }
    priorRunIds.set(t3ThreadId, existing);
  };
  const taking = yield* Semaphore.make(1);
  // The provider conversation each bot thread continued when its channel history was last read.
  const sessions = new Map<string, ThreadSession>();
  const onBackup = new Set<string>();
  const wakes = new Set<number>();
  const inFlightDeliveries = new Set<string>();

  const remember = (
    agentId: string,
    openbotThreadId: string,
    messages: ReadonlyArray<TurnMessage>,
  ) => {
    const snapshot = toConversationSnapshot(agentId, openbotThreadId, messages);
    snapshots.set(openbotThreadId, snapshot);
    return snapshot;
  };
  const conversation = (agentId: string, threadId: string | null): ConversationSnapshot =>
    (threadId === null ? undefined : snapshots.get(threadId)) ??
    toConversationSnapshot(agentId, threadId ?? "", []);
  database.threads = {
    readConversation: conversation,
    readTurnConversation: (agentId, threadId, turnId) => {
      const snapshot = conversation(agentId, threadId);
      return {
        ...snapshot,
        messages: snapshot.messages.filter((message) => message.turnId == turnId),
      };
    },
    readLatestTurnId: (turnIds) => {
      const latest = [...snapshots.values()]
        .flatMap((snapshot) => snapshot.messages)
        .filter((message) => message.turnId !== undefined && turnIds.includes(message.turnId))
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
        .at(-1);
      return latest?.turnId ?? null;
    },
    activeProviderSession: (threadId, provider) => {
      const session = sessions.get(threadId);
      return session === undefined
        ? null
        : {
            id: session.key,
            threadId,
            provider,
            externalSessionId: session.key,
            model: "",
            effort: "",
            state: "active",
            createdAt: "",
            updatedAt: "",
            resumeCursor: null,
          };
    },
  } satisfies T3Threads;

  const finishBotMemories = (
    turnId: string,
    status: string,
    observed?: ReadonlySet<string>,
  ): void => {
    channels.markTurnFinished(turnId);
    channels.botMemories.actions.finishTurn(turnId, status);
    if (observed) {
      for (const runId of observed) {
        if (runId !== turnId) {
          channels.markTurnFinished(runId);
          channels.botMemories.actions.finishTurn(runId, status);
        }
      }
    }
  };

  const resolveExternalChannelRequest = (channelId: string, taskId: string | undefined) => {
    if (!taskId || !service.store.exists(channelId)) return null;
    const tasks = service.store.tasks(channelId);
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (!task) return null;
    const rootTask =
      task.rootTaskId && task.rootTaskId !== task.id
        ? (tasks.find((candidate) => candidate.id === task.rootTaskId) ?? task)
        : task;
    const requestMessage = service.store
      .messages(channelId)
      .find((entry) => entry.message.id === rootTask.requestMessageId);
    if (!requestMessage || !requestMessage.author.id.startsWith("external:")) return null;
    return {
      bindingKey: `channel-msg:${channelId}:${requestMessage.message.id}`,
      targetKey: `channel:${channelId}`,
      senderActorId: requestMessage.author.id,
      text: requestMessage.message.text,
    };
  };

  const forwardExternalReply = Effect.fn("DeliveryRunner.forwardExternalReply")(function* (
    keys: ReadonlyArray<string>,
    text: string,
    agentId: string,
    replaceMessageId?: string | null,
  ) {
    for (const key of keys) {
      const outcome = yield* channels.messaging
        .forwardReplyToExternal(key, text, {
          agentId,
          ...(replaceMessageId !== undefined ? { replaceMessageId } : {}),
        })
        .pipe(
          Effect.orElseSucceed(() => ({ posted: false as const, failure: "unknown" as const })),
        );
      if (outcome.posted) return;
    }
  });

  // Fallback for background wake runs that finish after the originating channel delivery has already settled.
  const syncLateChannelRun = Effect.fn("DeliveryRunner.syncLateChannelRun")(function* (run: {
    readonly id: string;
    readonly status: string;
    readonly threadId: ThreadId;
    readonly userMessageId?: string;
  }) {
    if (
      run.status !== "completed" ||
      active.has(run.threadId) ||
      run.userMessageId?.startsWith("idle-compact:") ||
      run.userMessageId?.startsWith(OPENBOT_ID_PREFIX) ||
      priorRunIds.get(run.threadId)?.has(run.id) ||
      turns.quietTurn(run.id)
    ) {
      return;
    }
    const link = links.byT3Thread(run.threadId);
    if (!link) return;
    const isEligible = () => {
      const channelId = service.store.channelForThread(link.openbotThreadId);
      if (!channelId || !service.store.exists(channelId)) return null;
      const channel = service.store.get(channelId);
      if (channel.archived) return null;
      if (!channel.members.some((member) => member.agentId === link.agentId)) return null;
      const latestTask = service.store
        .tasks(channelId)
        .filter((task) => task.ownerAgentId === link.agentId)
        .at(-1);
      if (
        latestTask !== undefined &&
        (latestTask.state === "paused" ||
          latestTask.state === "failed" ||
          latestTask.state === "waiting" ||
          latestTask.state === "cancelled")
      ) {
        return null;
      }
      return channelId;
    };
    const channelIdBefore = isEligible();
    if (channelIdBefore === null) return;
    const replies = yield* threads.read(run.threadId, run.id);
    if (
      active.has(run.threadId) ||
      priorRunIds.get(run.threadId)?.has(run.id) ||
      links.byT3Thread(run.threadId)?.openbotThreadId !== link.openbotThreadId ||
      turns.quietTurn(run.id)
    ) {
      return;
    }
    const channelId = isEligible();
    if (channelId === null) return;
    const nonCommentary = replies.filter(
      (message) =>
        !message.streaming && message.phase !== "commentary" && message.text.trim().length > 0,
    );
    if (
      nonCommentary.length > 0 &&
      nonCommentary.every((message) => isNoUpdateText(message.text))
    ) {
      recordPriorRuns(run.threadId, [run.id]);
      return;
    }
    const completedReplies = replies.filter(
      (message) =>
        !message.streaming && message.text.trim().length > 0 && !isNoUpdateText(message.text),
    );
    if (completedReplies.length === 0) return;
    const incoming = toConversationSnapshot(link.agentId, link.openbotThreadId, completedReplies);
    const previous = snapshots.get(link.openbotThreadId);
    const existingIds = new Set(previous?.messages.map((message) => message.id) ?? []);
    const freshMessages = incoming.messages.filter((message) => !existingIds.has(message.id));
    if (freshMessages.length === 0) return;
    const nextSnapshot: ConversationSnapshot = {
      ...incoming,
      messages: [...(previous?.messages ?? []), ...freshMessages],
      revision: (previous?.revision ?? 0) + 1,
    };
    const messagesBefore = service.store.messages(channelId);
    const lastMessageIdBefore = messagesBefore.at(-1)?.message.id ?? null;
    snapshots.set(link.openbotThreadId, nextSnapshot);
    service.event({
      type: "turn-started",
      agentId: link.agentId,
      threadId: link.openbotThreadId,
      turnId: run.id,
      origin: "unknown",
    });
    service.event({ type: "conversation", snapshot: nextSnapshot });
    service.event({
      type: "turn-completed",
      agentId: link.agentId,
      threadId: link.openbotThreadId,
      turnId: run.id,
      status: "completed",
    });
    const messagesAfter = service.store.exists(channelId) ? service.store.messages(channelId) : [];
    const persistedNewMessage =
      messagesAfter.length > messagesBefore.length ||
      (messagesAfter.at(-1)?.message.id ?? null) !== lastMessageIdBefore;
    if (!persistedNewMessage) {
      if (previous !== undefined) snapshots.set(link.openbotThreadId, previous);
      else snapshots.delete(link.openbotThreadId);
      return;
    }
    recordPriorRuns(run.threadId, [run.id]);
    const lateAnswer = completedReplies.findLast(
      (item) => item.phase != "commentary" && item.text.trim().length > 0,
    );
    if (lateAnswer) {
      const latestTask = service.store
        .tasks(channelId)
        .filter((task) => task.ownerAgentId === link.agentId)
        .at(-1);
      const externalReq = resolveExternalChannelRequest(channelId, latestTask?.id);
      if (
        externalReq !== null &&
        channels.messaging.getInboundRoute(externalReq.bindingKey) !== null
      ) {
        yield* forwardExternalReply([externalReq.bindingKey], lateAnswer.text, link.agentId).pipe(
          Effect.ignore,
        );
      }
    }
  });

  const reviews = yield* makeBotMemoryReviews(channels, threads, {
    safeModeActive: () => channels.safeMode.isActive(),
  });
  yield* threads.finishedRuns.pipe(
    Stream.runForEach((run) =>
      Effect.gen(function* () {
        channels.markTurnFinished(run.id);
        const endedActive = active.get(run.threadId);
        if (endedActive) {
          channels.computerUse.agentTurnEnded(endedActive.agentId, run.threadId);
        }
        yield* channels.mobileBridge.cancelForTurn(run.id).pipe(Effect.ignore);
        const committed = channels.botMemories.actions.finishTurn(run.id, run.status);
        if (run.status == "failed")
          yield* threads
            .resumeLimitedChat(run, limits)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not switch accounts for a limited bot chat.", cause),
              ),
            );
        yield* syncLateChannelRun(run).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not sync a late background wake reply to the channel.", cause),
          ),
        );
        yield* reviews
          .turnEnded(run, committed)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not record a bot memory turn.", cause),
            ),
          );
      }),
    ),
    Effect.catch((error) => Effect.logError("Could not follow bot memory changes.", error)),
    Effect.forkIn(scope, { startImmediately: true }),
  );
  yield* threads.updates.pipe(
    Stream.runForEach((item) =>
      Effect.gen(function* () {
        const taskTurn = activeTaskTurns.get(item.threadId);
        if (taskTurn && item.runId === taskTurn.turnId && item.type === "assistant_message") {
          const text = item.text.trim();
          if (text.length > 0) {
            channels.agentTasks.recordAssistantMessage(taskTurn.taskId, item.text, taskTurn.turnId);
            channels.agentTasks.updateProgress(
              taskTurn.taskId,
              text.length > 200 ? `${text.slice(0, 197)}...` : text,
            );
          }
        }
        const running = active.get(item.threadId);
        if (!running || item.runId === null) return;
        if (item.runId !== running.turnId && priorRunIds.get(item.threadId)?.has(item.runId)) {
          return;
        }
        running.observedRunIds.add(item.runId);
        const { agentId, threadId, turnId, channelId } = running;
        const stepChanged =
          channelId !== undefined
            ? turns.observe(turnId, item, { channelId, agentId })
            : turns.observe(turnId, item);
        if (item.type === "approval_request") {
          if (channels.approvalAutomation.autoApproves(agentId)) {
            const bot = bots.get(agentId);
            if (bot) {
              const attention = yield* threads
                .localAttention(bot.projectId, [])
                .pipe(Effect.orElseSucceed(() => []));
              const matching = attention.find(
                (entry) =>
                  entry.kind === "approval" &&
                  entry.id === item.requestId &&
                  entry.threadId === item.threadId,
              );
              if (matching && matching.kind === "approval") {
                yield* matching.respond("accept").pipe(Effect.ignore);
              }
            }
          } else if (item.status === "pending") {
            channels.agentRoutines.markNeedsAttention(turnId);
            const activeRun = channels.externalImBridge.findActiveRun(agentId, item.threadId);
            if (activeRun) {
              const kindLabel =
                item.requestKind === "command"
                  ? "Run command"
                  : item.requestKind === "file-change"
                    ? "Change files"
                    : item.requestKind === "file-read"
                      ? "Read files"
                      : "Permissions";
              const teammate = activeRun.agentId !== agentId ? bots.get(agentId)?.name : undefined;
              const title = teammate
                ? `${teammate} needs approval (${kindLabel})`
                : `Approval needed (${kindLabel})`;
              const detailText = redactSecrets(
                [item.title, item.prompt, item.reason].filter(Boolean).join("\n"),
              ).trim();
              const message =
                detailText.length > 0
                  ? `\`\`\`\n${detailText.slice(0, 1_200)}\n\`\`\``
                  : `Allow ${kindLabel.toLowerCase()}?`;
              const bot = bots.get(agentId);
              yield* channels.externalImBridge
                .surfaceApproval({
                  kind: "tool",
                  requestId: item.requestId,
                  agentId,
                  threadId: item.threadId,
                  title,
                  message,
                  approveLabel: "Approve",
                  declineLabel: "Deny",
                  danger: true,
                  resolve: Effect.fn("DeliveryRunner.resolveExternalApproval")(
                    function* (decision) {
                      if (!bot) return;
                      const attention = yield* threads
                        .localAttention(bot.projectId, [])
                        .pipe(Effect.orElseSucceed(() => []));
                      const matching = attention.find(
                        (entry) =>
                          entry.kind === "approval" &&
                          entry.id === item.requestId &&
                          entry.threadId === item.threadId,
                      );
                      if (matching && matching.kind === "approval") {
                        yield* matching.respond(decision).pipe(Effect.ignore);
                      }
                    },
                  ),
                })
                .pipe(Effect.asVoid, Effect.ignore);
            }
          } else {
            channels.agentRoutines.markRunningForTurn(turnId);
            const resolvedLabel =
              item.status === "completed"
                ? "✅ Answered in app"
                : item.status === "cancelled"
                  ? "❌ Cancelled in app"
                  : "❌ Resolved in app";
            yield* channels.externalImBridge
              .markApprovalResolvedExternally("tool", item.requestId, resolvedLabel)
              .pipe(Effect.ignore);
          }
        } else if (item.type === "user_input_request") {
          if (item.status === "pending") {
            channels.agentRoutines.markNeedsAttention(turnId);
          } else {
            channels.agentRoutines.markRunningForTurn(turnId);
          }
        } else if (item.type === "assistant_message" || item.type === "dynamic_tool") {
          channels.agentRoutines.markRunningForTurn(turnId);
        }
        if (item.type === "assistant_message") {
          if (item.text.trim().length > 0) {
            yield* channels.externalImBridge.updateProgress(item.threadId, item.text);
          }
          if (channelId !== undefined) {
            const incoming = toConversationSnapshot(
              agentId,
              threadId,
              [
                {
                  id: item.messageId,
                  turnId,
                  text: item.text,
                  createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
                  streaming: item.streaming,
                  phase: item.phase,
                },
              ],
              turnId,
            );
            const previous = progress.get(threadId);
            const message = incoming.messages[0]!;
            const messages = previous?.messages.slice() ?? [];
            const baseId = normalizeChannelMessageId(item.messageId);
            const commentaryId = narrationId(item.messageId);
            const index = messages.findIndex(
              (entry) =>
                entry.id === message.id || entry.id === baseId || entry.id === commentaryId,
            );
            if (index < 0) messages.push(message);
            else messages[index] = message;
            progress.set(threadId, {
              ...incoming,
              messages,
              revision: (previous?.revision ?? 0) + 1,
            });
          }
        }
        if (stepChanged && channelId !== undefined) {
          yield* PubSub.publish(channels.events, { type: "turnActivity", channelId });
        }
        if (item.type === "todo_list") {
          running.latestPlan = {
            explanation: item.explanation ?? null,
            steps: item.steps.map((step) => ({
              text: step.text,
              status: step.status === "running" ? "in_progress" : step.status,
            })),
          };
        } else if (item.type === "command_execution") {
          running.toolSteps.set(item.id, {
            kind: "tool",
            tool: "command_execution",
            command: item.input,
            failed: item.status === "failed",
            ...(item.output ? { result: item.output } : {}),
          });
          if (item.status === "completed") {
            const bot = bots.profile(running.agentId);
            const instanceId = bot?.modelSelection?.instanceId;
            const provider = instanceId ? (bots.driverOf(instanceId) ?? instanceId) : "codex";
            const model = bot?.modelSelection?.model ?? "unknown";
            yield* recordItemSkillLoads({
              db: channels.database.connection,
              item: { command: item.input },
              agentId: running.agentId,
              sessionId: item.threadId,
              turnId: running.turnId,
              itemId: item.id,
              provider,
              model,
              cwd: bot?.workspacePath ?? null,
              workspace: bot?.workspacePath ?? null,
            }).pipe(Effect.ignore);
          }
        } else if (item.type === "file_change") {
          running.toolSteps.set(item.id, {
            kind: "tool",
            tool: "file_change",
            text: item.fileName,
            failed: item.status === "failed",
          });
          if (item.status === "completed" && item.fileName) {
            const bot = bots.profile(running.agentId);
            const instanceId = bot?.modelSelection?.instanceId;
            const provider = instanceId ? (bots.driverOf(instanceId) ?? instanceId) : "codex";
            const model = bot?.modelSelection?.model ?? "unknown";
            yield* recordItemSkillLoads({
              db: channels.database.connection,
              item: {},
              filePaths: [item.fileName],
              agentId: running.agentId,
              sessionId: item.threadId,
              turnId: running.turnId,
              itemId: item.id,
              provider,
              model,
              cwd: bot?.workspacePath ?? null,
              workspace: bot?.workspacePath ?? null,
            }).pipe(Effect.ignore);
          }
        } else if (item.type === "file_search" || item.type === "web_search") {
          running.toolSteps.set(item.id, {
            kind: "tool",
            tool: item.type,
            failed: item.status === "failed",
          });
        } else if (item.type === "subagent") {
          running.toolSteps.set(item.id, {
            kind: "tool",
            tool: "subagent",
            failed: item.status === "failed",
          });
        } else if (item.type === "dynamic_tool") {
          running.toolSteps.set(item.id, {
            kind: "tool",
            tool: item.toolName || "dynamic_tool",
            failed: item.status === "failed",
          });
          running.observedToolSteps.add(item.id);
          const toolLabel = item.toolName ? `Running ${item.toolName}…` : "Running tool…";
          yield* channels.externalImBridge.updateProgress(item.threadId, toolLabel);
          const maxTurnsPerRun = channels.adminPolicies.policies().maxTurnsPerRun;
          if (
            maxTurnsPerRun !== null &&
            !running.maxTurnsExceeded &&
            running.observedToolSteps.size > maxTurnsPerRun
          ) {
            running.maxTurnsExceeded = true;
            yield* Effect.logWarning(
              "OpenBot channel turn exceeded maxTurnsPerRun host policy; interrupting turn.",
              {
                agentId,
                threadId: item.threadId,
                turnId,
                maxTurnsPerRun,
                observedSteps: running.observedToolSteps.size,
              },
            );
            yield* threads.interrupt({ threadId: item.threadId, turnId }).pipe(Effect.ignore);
          }
        }
        if (
          channelId !== undefined &&
          (item.type === "assistant_message" || item.type === "dynamic_tool")
        ) {
          service.event({
            type: "turn-progress",
            running: true,
            agentId,
            threadId,
            turnId,
            detail: "",
          });
        }
      }),
    ),
    Effect.catch((failure) => Effect.logError("Channel progress stopped.", failure)),
    Effect.forkIn(scope, { startImmediately: true }),
  );

  // Held work starts again when the limit it waits on ends; one timer per reset time.
  const wakeAt = Effect.fn("DeliveryRunner.wakeAt")(function* (until: number) {
    if (wakes.has(until)) return;
    wakes.add(until);
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.sleep(Duration.millis(Math.max(0, until - now))).pipe(
      Effect.andThen(Effect.suspend(() => (isSafeModeActive() ? Effect.void : service.wake()))),
      Effect.andThen(Effect.suspend(() => scan)),
      Effect.catch((failure) =>
        Effect.logError("Held channel work could not start again.", failure),
      ),
      Effect.ensuring(Effect.sync(() => wakes.delete(until))),
      Effect.forkIn(scope),
    );
  });

  /** The bot's model is at its usage limit: run the task again on a backup, or once it ends. */
  const holdForLimit = Effect.fn("DeliveryRunner.holdForLimit")(function* (
    context: DeliveryContext,
    detail: { readonly turnId?: string },
  ) {
    const agentId = context.delivery.recipientAgentId;
    const bot = bots.profile(agentId);
    const next = bot === undefined ? ({ _tag: "none" } as const) : limits.choose(bot);
    if (next._tag == "none") return false;
    if (!(yield* service.requeueForLimit(context.delivery.id))) return false;
    mailbox.setStatus(context.delivery.id, "interrupted", {
      ...detail,
      error: "The bot's model reached its usage limit.",
    });
    if (next._tag != "held") {
      if (next._tag == "backup") onBackup.add(agentId);
      else onBackup.delete(agentId);
      const target =
        next._tag == "own" || next.selection.model == next.own.model
          ? `${next.selection.model} (${next.selection.instanceId})`
          : next.selection.model;
      service.noteModelSwitch(
        agentId,
        `Usage limit reached. Switched to ${target}.`,
        "model-switch:usage-limit",
      );
    } else {
      yield* wakeAt(next.until);
    }
    return true;
  });

  const notifyExternalStatus = (
    targetKey: string | null,
    status: {
      readonly type: "working" | "completed" | "failed" | "stopped";
      readonly reason?: string;
    },
  ): Effect.Effect<void> =>
    targetKey === null
      ? Effect.void
      : status.type === "working"
        ? channels.messaging.sendStatusUpdate(targetKey, status).pipe(Effect.asVoid, Effect.ignore)
        : channels.externalImBridge
            .finishRun(targetKey, status.type, {
              clearStatusMessage: status.type === "completed",
              messaging: channels.messaging,
              ...(status.reason !== undefined ? { reason: status.reason } : {}),
            })
            .pipe(Effect.asVoid, Effect.ignore);

  const claimDmExternalRoute = Effect.fn("DeliveryRunner.claimDmExternalRoute")(
    function* (deliveryId: string, agentId: string, text: string) {
      const deliveryRouteKey = `delivery:${deliveryId}`;
      const claimed = yield* channels.messaging.claimInboundRoute({
        bindingKey: deliveryRouteKey,
        targetKey: `bot:${agentId}`,
        text,
      });
      if (claimed !== null) return claimed;
      if (channels.externalImBridge.getQueuedEntryForDelivery(deliveryId) === null) return null;
      return yield* channels.messaging.claimInboundRoute({
        bindingKey: deliveryRouteKey,
        targetKey: `bot:${agentId}`,
      });
    },
    Effect.orElseSucceed(() => null),
  );

  const claimChannelExternalRoute = Effect.fn("DeliveryRunner.claimChannelExternalRoute")(
    function* (externalReq: {
      readonly bindingKey: string;
      readonly targetKey: string;
      readonly senderActorId: string;
      readonly text: string;
    }) {
      const claimed = yield* channels.messaging.claimInboundRoute(externalReq);
      if (claimed !== null) return claimed;
      return yield* channels.messaging.claimInboundRoute({
        bindingKey: externalReq.bindingKey,
        targetKey: externalReq.targetKey,
        senderActorId: externalReq.senderActorId,
      });
    },
    Effect.orElseSucceed(() => null),
  );

  const boundExternalKeyForContext = (context: DeliveryContext): string | null => {
    if (context.channelId !== undefined) {
      const externalReq = resolveExternalChannelRequest(context.channelId, context.taskId);
      if (externalReq !== null && channels.messaging.getInboundRoute(externalReq.bindingKey)) {
        return externalReq.bindingKey;
      }
      return null;
    }
    if (context.delivery.sender.kind === "user" && !context.localScript) {
      const key = `delivery:${context.delivery.id}`;
      return channels.messaging.getInboundRoute(key) ? key : null;
    }
    return null;
  };

  const failDelivery = Effect.fn("DeliveryRunner.failDelivery")(function* (
    context: DeliveryContext,
    reason: string,
    detail?: {
      readonly turnId?: string;
      readonly modelSelection?: ModelSelection | null;
      readonly startedAt?: number | null;
    },
  ) {
    emptyRetries.delete(context.delivery.id);
    channels.externalImBridge.markQueuedDeliveryFinished(context.delivery.id);
    const failedAgentTask =
      context.channelId === undefined && context.taskId
        ? channels.agentTasks.get(context.taskId)
        : null;
    const turnId =
      detail?.turnId ??
      failedAgentTask?.activeTurnId ??
      context.delivery.turnId ??
      `failed:${context.delivery.id}`;
    mailbox.setStatus(context.delivery.id, "failed", {
      ...(detail?.turnId ? { turnId: detail.turnId } : {}),
      error: reason,
    });
    if (failedAgentTask) {
      channels.agentTasks.markCompleted(failedAgentTask.id, "failed", reason, {
        turnId,
        answer: reason,
      });
    }
    if (detail?.modelSelection) {
      const failureClass = classifyProviderFailureClass(reason);
      if (failureClass !== null) {
        const parsedReset = parseUsageLimitResetAt(reason);
        const nowMs = clock.currentTimeMillisUnsafe();
        const resetMs = parsedReset ? Date.parse(parsedReset) : Number.NaN;
        const resetDelayMs = Number.isFinite(resetMs) && resetMs > nowMs ? resetMs - nowMs : null;
        limits.recordFailure(detail.modelSelection, {
          failureClass,
          resetDelayMs,
          reason,
        });
      }
    }
    channels.recordDeliveryAnswer({
      agentId: context.delivery.recipientAgentId,
      deliveryId: context.delivery.id,
      turnId,
      text: reason,
      status: "failed",
      modelSelection: detail?.modelSelection ?? null,
      startedAt: detail?.startedAt ?? null,
    });
    if (context.channelId !== undefined) {
      yield* service.deliveryFailed(context.delivery.id, reason);
    } else if (context.delivery.sender.kind === "routine" && !context.continuesWait) {
      yield* channels.routineResults
        .onRoutineFinished({
          runId: context.delivery.sender.runId,
          routineId: context.delivery.sender.routineId,
          agentId: context.delivery.recipientAgentId,
          routineName: context.delivery.sender.routineName,
          turnId: detail?.turnId ?? context.delivery.turnId ?? null,
          answer: null,
          quiet: true,
          status: "failed",
        })
        .pipe(Effect.ignore);
    }
    yield* notifyExternalStatus(boundExternalKeyForContext(context), { type: "failed", reason });
  });

  type FollowOutcome =
    | { readonly _tag: "done" }
    | { readonly _tag: "retry"; readonly selection: ModelSelection };

  const offerManualBackupSwitch = Effect.fn("DeliveryRunner.offerManualBackupSwitch")(function* (
    bot: BotProfile,
    failedSelection: ModelSelection,
    until: number,
    tried: Set<string>,
    threadId?: string | null,
  ): Effect.fn.Return<ModelSelection | null> {
    if (bot.backupModels?.automatic !== false || !channels.askUi) return null;
    const candidate = limits.chooseManualBackup(bot, tried);
    if (!candidate) return null;
    const decision = yield* channels.askUi
      .requestInput({
        kind: "ask_ui",
        agentId: bot.id,
        agentName: bot.name,
        ...(threadId ? { threadId } : {}),
        title: "Usage limit reached",
        message: `${bot.name}'s model (${failedSelection.model}) reached its usage limit. Switch to backup model ${candidate.model} and retry?`,
        actions: [
          { id: "switch", label: `Switch to ${candidate.model}`, style: "primary" },
          { id: "cancel", label: "Cancel", style: "secondary" },
        ],
      })
      .pipe(Effect.orElseSucceed(() => ({ status: "skipped" as const, requestId: "" })));
    if (decision.status === "answered" && decision.actionId === "switch") {
      limits.activateBackup(bot, candidate, until);
      onBackup.add(bot.id);
      return candidate;
    }
    return null;
  });

  const attemptLimitFailover = Effect.fn("DeliveryRunner.attemptLimitFailover")(function* (
    context: DeliveryContext,
    openbotThreadId: string | null,
    turn: ChannelTurn,
    failedSelection: ModelSelection,
    resetAt: string | null,
    tried: Set<string>,
    reason: string | null,
    structured: boolean,
  ): Effect.fn.Return<FollowOutcome, ChannelOperationError | ChannelThreadError> {
    const agentId = context.delivery.recipientAgentId;
    const bot = bots.profile(agentId);
    const recoverable =
      openbotThreadId !== null ||
      context.senderTaskId !== undefined ||
      context.localScript ||
      context.delivery.sender.kind == "routine";
    tried.add(selectionKeyOf(failedSelection));
    const until = limits.recordUsageLimit(failedSelection, resetAt);
    const nowMs = clock.currentTimeMillisUnsafe();
    limits.recordFailure(failedSelection, {
      failureClass: "usage_limit",
      resetDelayMs: Math.max(1, until - nowMs),
      reason: reason ?? "Usage limit reached.",
    });
    const autoNext = bot ? limits.failoverForLimit(bot, failedSelection, { resetAt, tried }) : null;
    const manualNext =
      autoNext === null && bot
        ? yield* offerManualBackupSwitch(bot, failedSelection, until, tried, turn.threadId)
        : null;
    const next = autoNext ?? manualNext;
    yield* wakeAt(until);
    if (structured && resetAt !== null) {
      // The channel runs the task again itself, so T3's own resume would answer it twice.
      yield* threads.keepLimitedTurn({ turn, resetAt });
    }
    if (next !== null) {
      if (openbotThreadId !== null && next.instanceId != failedSelection.instanceId) {
        limits.resetContextCharacters(openbotThreadId);
      }
      yield* Effect.logInfo("Failing over bot delivery after usage limit.", {
        agentId,
        deliveryId: context.delivery.id,
        fromInstanceId: failedSelection.instanceId,
        fromModel: failedSelection.model,
        toInstanceId: next.instanceId,
        toModel: next.model,
      });
      if (openbotThreadId !== null) {
        if (yield* holdForLimit(context, { turnId: turn.turnId })) return { _tag: "done" as const };
      } else if (structured && recoverable) {
        mailbox.setStatus(context.delivery.id, "queued", { turnId: turn.turnId });
        return { _tag: "done" as const };
      } else {
        return { _tag: "retry" as const, selection: next };
      }
    } else {
      yield* Effect.logWarning("All pool accounts exhausted for bot delivery.", {
        agentId,
        deliveryId: context.delivery.id,
        failedInstanceId: failedSelection.instanceId,
        model: failedSelection.model,
        reason,
      });
      if (openbotThreadId === null) {
        if (recoverable) {
          mailbox.setStatus(context.delivery.id, "queued", { turnId: turn.turnId });
          return { _tag: "done" as const };
        }
      } else if (yield* holdForLimit(context, { turnId: turn.turnId })) {
        return { _tag: "done" as const };
      }
    }
    yield* failDelivery(context, reason ?? "The bot's model reached its usage limit.", {
      turnId: turn.turnId,
      modelSelection: failedSelection,
    });
    return { _tag: "done" as const };
  });

  const attemptEarlyProviderFailover = Effect.fn("DeliveryRunner.attemptEarlyProviderFailover")(
    function* (
      context: DeliveryContext,
      openbotThreadId: string | null,
      failedSelection: ModelSelection,
      tried: Set<string>,
      reason: string,
    ): Effect.fn.Return<ModelSelection | null> {
      const agentId = context.delivery.recipientAgentId;
      const bot = bots.profile(agentId);
      limits.recordFailure(failedSelection, {
        failureClass: classifyProviderFailureClass(reason) ?? "transient",
        reason,
      });
      if (!bot?.backupModels?.automatic) return null;
      tried.add(selectionKeyOf(failedSelection));
      const next = limits.chooseBackup(bot, tried);
      if (next === null) return null;
      if (openbotThreadId !== null && next.instanceId != failedSelection.instanceId) {
        limits.resetContextCharacters(openbotThreadId);
      }
      yield* Effect.logInfo("Failing over bot delivery after early transient provider error.", {
        agentId,
        deliveryId: context.delivery.id,
        fromInstanceId: failedSelection.instanceId,
        fromModel: failedSelection.model,
        toInstanceId: next.instanceId,
        toModel: next.model,
        reason,
      });
      return next;
    },
  );

  const EARLY_PROVIDER_FAILOVER_COOLDOWN_MS = 60_000;

  const failoverEarlyInFollow = Effect.fn("DeliveryRunner.failoverEarlyInFollow")(function* (
    context: DeliveryContext,
    openbotThreadId: string | null,
    turn: ChannelTurn,
    failedSelection: ModelSelection,
    tried: Set<string>,
    reason: string,
  ): Effect.fn.Return<FollowOutcome | null, ChannelOperationError> {
    const next = yield* attemptEarlyProviderFailover(
      context,
      openbotThreadId,
      failedSelection,
      tried,
      reason,
    );
    if (next === null) return null;
    if (openbotThreadId === null) {
      return { _tag: "retry" as const, selection: next };
    }
    const agentId = context.delivery.recipientAgentId;
    const bot = bots.profile(agentId);
    const now = yield* Clock.currentTimeMillis;
    const until = now + EARLY_PROVIDER_FAILOVER_COOLDOWN_MS;
    limits.limit(failedSelection, until);
    if (bot) {
      limits.activateBackup(bot, next, until);
      onBackup.add(agentId);
    }
    yield* wakeAt(until);
    if (yield* service.requeueForLimit(context.delivery.id)) {
      mailbox.setStatus(context.delivery.id, "interrupted", {
        turnId: turn.turnId,
        error: reason,
      });
      return { _tag: "done" as const };
    }
    return null;
  });

  const follow = Effect.fn("DeliveryRunner.follow")(function* (
    context: DeliveryContext,
    openbotThreadId: string | null,
    turn: ChannelTurn,
    selection: ModelSelection | null,
    tried: Set<string>,
  ): Effect.fn.Return<FollowOutcome, ChannelOperationError | ChannelThreadError> {
    const agentId = context.delivery.recipientAgentId;
    const waited = yield* Effect.result(threads.wait(turn));
    if (Result.isFailure(waited)) {
      const error = waited.failure;
      turns.finish(turn.turnId, "failed");
      finishBotMemories(turn.turnId, "failed", active.get(turn.threadId)?.observedRunIds);
      if (selection !== null && isUsageLimitError(error.reason)) {
        return yield* attemptLimitFailover(
          context,
          openbotThreadId,
          turn,
          selection,
          parseUsageLimitResetAt(error.reason),
          tried,
          error.reason,
          false,
        );
      }
      if (selection !== null && isEarlyTransientProviderError(error.reason)) {
        const earlyOutcome = yield* failoverEarlyInFollow(
          context,
          openbotThreadId,
          turn,
          selection,
          tried,
          error.reason,
        );
        if (earlyOutcome !== null) return earlyOutcome;
      }
      return yield* error;
    }
    const ended = waited.success;
    const turnStartedAt = active.get(turn.threadId)?.startedAt ?? null;
    const failure = turns.finish(turn.turnId, ended.status);
    finishBotMemories(
      turn.turnId,
      failure !== undefined ? "failed" : ended.status,
      active.get(turn.threadId)?.observedRunIds,
    );
    const turnCostUsd = yield* turnCostEstimator.estimateTurnCostUsd({
      threadId: turn.threadId,
      turnId: turn.turnId,
      selection,
    });
    if (turnCostUsd !== null) {
      channels.recordTurnCost(agentId, turn.turnId, turnCostUsd);
    }
    if (openbotThreadId !== null && links.get(openbotThreadId)?.t3ThreadId !== turn.threadId) {
      yield* notifyExternalStatus(boundExternalKeyForContext(context), { type: "stopped" });
      return { _tag: "done" as const };
    }
    if (ended.usageLimit !== null) {
      return yield* attemptLimitFailover(
        context,
        openbotThreadId,
        turn,
        ended.usageLimit.selection,
        ended.usageLimit.resetAt,
        tried,
        null,
        true,
      );
    }
    if (failure !== undefined && selection !== null && isUsageLimitError(failure)) {
      return yield* attemptLimitFailover(
        context,
        openbotThreadId,
        turn,
        selection,
        parseUsageLimitResetAt(failure),
        tried,
        failure,
        false,
      );
    }
    const producedAnswer = ended.messages.some(
      (item) =>
        item.turnId == turn.turnId &&
        !item.streaming &&
        item.phase != "commentary" &&
        item.text.trim().length > 0,
    );
    if (
      !producedAnswer &&
      failure !== undefined &&
      selection !== null &&
      isEarlyTransientProviderError(failure)
    ) {
      const earlyOutcome = yield* failoverEarlyInFollow(
        context,
        openbotThreadId,
        turn,
        selection,
        tried,
        failure,
      );
      if (earlyOutcome !== null) return earlyOutcome;
    }
    if (ended.status == "completed") {
      const replyCharacters = ended.messages
        .filter((message) => message.turnId == turn.turnId && !message.streaming)
        .reduce((sum, message) => sum + message.text.length, 0);
      if (openbotThreadId !== null) {
        limits.recordContextCharacters(
          openbotThreadId,
          replyCharacters,
          sessions.get(openbotThreadId)?.key,
        );
      } else {
        limits.recordContextCharacters(turn.threadId, replyCharacters);
      }
    }
    if (openbotThreadId === null) {
      const { delivery, senderTaskId } = context;
      activeTaskTurns.delete(turn.threadId);
      const agentTask = context.taskId ? channels.agentTasks.get(context.taskId) : null;
      const quiet = turns.quietTurn(turn.turnId);
      if (failure != null) {
        yield* failDelivery(context, failure, {
          turnId: turn.turnId,
          modelSelection: selection,
          startedAt: turnStartedAt,
        });
        return { _tag: "done" as const };
      }
      const answer = ended.messages.findLast(
        (item) =>
          item.turnId == turn.turnId &&
          !item.streaming &&
          item.phase != "commentary" &&
          item.text.trim().length > 0,
      );
      const effectiveAnswer = quiet ? undefined : answer;
      if (delivery.sender.kind == "routine" && !context.continuesWait) {
        if (ended.status == "completed" && effectiveAnswer) {
          channels.flows.saveAnswer(
            delivery.sender.runId,
            agentId,
            turn.turnId,
            effectiveAnswer.text,
          );
          channels.workflows.saveAnswer(delivery.id, agentId, turn.turnId, effectiveAnswer.text);
        }
        yield* channels.routineResults
          .onRoutineFinished({
            runId: delivery.sender.runId,
            routineId: delivery.sender.routineId,
            agentId,
            routineName: delivery.sender.routineName,
            deliveryId: delivery.id,
            turnId: turn.turnId,
            answer: ended.status == "completed" && effectiveAnswer ? effectiveAnswer.text : null,
            quiet: quiet || ended.status !== "completed" || !effectiveAnswer,
            status: ended.status,
          })
          .pipe(Effect.ignore);
      }
      if (
        senderTaskId &&
        isTeammateRequest(delivery) &&
        delivery.sender.kind == "agent" &&
        !mailbox.deliveryForKey(replyKey(delivery.id)) &&
        bots.has(delivery.sender.agentId)
      ) {
        const text =
          ended.status == "completed" && answer
            ? answer.text
            : `Task ${ended.status} without a final answer.`;
        yield* mailbox
          .enqueue({
            sender: { kind: "agent", agentId },
            recipientAgentIds: [delivery.sender.agentId],
            taskId: senderTaskId,
            senderTaskId: turn.threadId,
            replyToMessageId: delivery.messageId,
            text,
            expectsReply: false,
            idempotencyKey: replyKey(delivery.id),
          })
          .pipe(Effect.mapError((error) => channelFailure(error.cause)));
      }
      mailbox.setStatus(context.delivery.id, ended.status, { turnId: turn.turnId });
      if (agentTask) {
        if (ended.status === "completed" && effectiveAnswer) {
          channels.agentTasks.recordAssistantMessage(
            agentTask.id,
            effectiveAnswer.text,
            turn.turnId,
          );
        }
        channels.agentTasks.markCompleted(
          agentTask.id,
          ended.status === "completed"
            ? "completed"
            : ended.status === "interrupted"
              ? "interrupted"
              : "failed",
          null,
          { turnId: turn.turnId, answer: effectiveAnswer?.text ?? null },
        );
      }
      channels.recordDeliveryAnswer({
        agentId,
        deliveryId: delivery.id,
        turnId: turn.turnId,
        text: effectiveAnswer?.text ?? null,
        status: ended.status,
        modelSelection: selection,
        startedAt: turnStartedAt,
      });
      if (delivery.sender.kind === "user" && !context.localScript) {
        const deliveryRouteKey = `delivery:${delivery.id}`;
        const boundRoute = yield* claimDmExternalRoute(delivery.id, agentId, delivery.text);
        channels.externalImBridge.markQueuedDeliveryFinished(delivery.id);
        if (boundRoute !== null) {
          if (ended.status === "completed") {
            if (effectiveAnswer && !isNoUpdateText(effectiveAnswer.text)) {
              yield* channels.externalImBridge
                .deliverFinalWithRetry({
                  bindingKey: deliveryRouteKey,
                  connectionId: boundRoute.connectionId,
                  agentId,
                  outcome: "completed",
                  text: effectiveAnswer.text,
                  replaceMessageId: channels.externalImBridge.statusMessageIdFor(deliveryRouteKey),
                  messaging: channels.messaging,
                })
                .pipe(Effect.ignore);
            } else {
              yield* notifyExternalStatus(deliveryRouteKey, { type: "completed" });
            }
          } else {
            yield* notifyExternalStatus(deliveryRouteKey, {
              type: ended.status === "interrupted" ? "stopped" : "failed",
            });
          }
        } else if (ended.status === "completed") {
          const userMsg = active.get(turn.threadId)?.followUpUserMessage;
          channels.followUps.onTurnCompleted(agentId, [
            {
              id: userMsg?.id ?? (delivery.messageId || delivery.id),
              text: userMsg?.text ?? delivery.text,
              createdAt: userMsg?.createdAt ?? delivery.createdAt,
              author: "user",
              source: "user",
              status: "completed",
              senderMemberId: userMsg?.senderMemberId ?? OPENBOT_LOCAL_MEMBER_ID,
              ...(userMsg?.replyToMessageId
                ? { replyToMessageId: userMsg.replyToMessageId }
                : delivery.replyToMessageId
                  ? { replyToMessageId: delivery.replyToMessageId }
                  : {}),
            },
          ]);
        }
        // Plan continuation / finish check for user DM and Agent Task turns.
        const isContinuationTurn = continuationOriginByDelivery.has(delivery.id);
        const chainOrigin = continuationOriginByDelivery.get(delivery.id) ?? delivery.id;
        const continuationTaskId = context.taskId ?? turn.threadId;
        continuationOriginByDelivery.delete(delivery.id);
        if (ended.status !== "completed") {
          channels.approvalAutomation.continuation.cancel(agentId, continuationTaskId);
          continuationRequestByOrigin.delete(chainOrigin);
        } else if (
          !quiet &&
          channels.approvalAutomation.continuation.limit > 0 &&
          channels.safeMode.isOperationAllowed("chat")
        ) {
          const activeTurn = active.get(turn.threadId);
          const steps = activeTurn ? [...activeTurn.toolSteps.values()] : [];
          const plan = activeTurn?.latestPlan ?? null;
          const worked = steps.length > 0;
          const answerText = effectiveAnswer?.text ?? "";
          const originalRequest = continuationRequestByOrigin.get(chainOrigin) ?? delivery.text;
          const taskMessages = agentTask ? channels.agentTasks.messages(agentTask.id) : [];
          const priorTaskMessages =
            effectiveAnswer !== undefined ? taskMessages.slice(0, -1) : taskMessages;
          const contextLines: FinishCheckChatLine[] = priorTaskMessages
            .slice(-6)
            .map((entry) => ({ author: entry.role, text: entry.text }));
          const continueMode = waitsForUser(answerText) ? ("only" as const) : ("allowed" as const);
          const finishCheckMode =
            channels.approvalAutomation.finishCheckEnabled() &&
            (worked || leavesWorkUndone(answerText) || isContinuationTurn)
              ? continueMode
              : ("no" as const);
          const decision = channels.approvalAutomation.continuation.consider({
            agentId,
            taskId: continuationTaskId,
            deliveryIds: [chainOrigin],
            plan,
            answer: answerText,
            finishCheck: finishCheckMode,
            worked,
            origin: chainOrigin,
            request: originalRequest,
          });
          let continuationPrompt: string | null = null;
          if (decision?.kind === "nextStep" || decision?.kind === "plan") {
            continuationPrompt = channels.approvalAutomation.continuation.claimPrompt(
              agentId,
              continuationTaskId,
              chainOrigin,
            );
          } else if (decision?.kind === "check") {
            const checked = yield* channels
              .runFinishCheck(agentId, {
                request: [originalRequest],
                context: contextLines,
                steps,
                plan,
                answer: answerText,
                earlierGaps: decision.earlierGaps,
                continuations: decision.continuations,
              })
              .pipe(
                Effect.catchCause(() => Effect.succeed({ verdict: "done" as const, gap: null })),
              );
            if (checked.gap !== null) {
              const next = channels.approvalAutomation.continuation.afterFinishCheck(
                agentId,
                continuationTaskId,
                checked.gap,
              );
              if (next) {
                continuationPrompt = channels.approvalAutomation.continuation.claimPrompt(
                  agentId,
                  continuationTaskId,
                  chainOrigin,
                );
              }
            }
          }
          if (continuationPrompt !== null && mailbox.queuedDeliveryIds(agentId).length === 0) {
            const enqueued = yield* mailbox
              .enqueue({
                sender: { kind: "user" },
                recipientAgentIds: [agentId],
                taskId: continuationTaskId,
                text: continuationPrompt,
                replyToMessageId: delivery.messageId,
              })
              .pipe(Effect.orElseSucceed(() => null));
            const nextDeliveryId = enqueued?.deliveries[0]?.id;
            if (nextDeliveryId) {
              continuationOriginByDelivery.set(nextDeliveryId, chainOrigin);
              continuationRequestByOrigin.set(chainOrigin, originalRequest);
              if (continuationRequestByOrigin.size > 200) {
                const oldest = continuationRequestByOrigin.keys().next().value;
                if (oldest !== undefined) continuationRequestByOrigin.delete(oldest);
              }
            }
          } else {
            continuationRequestByOrigin.delete(chainOrigin);
          }
        }
      } else {
        channels.externalImBridge.markQueuedDeliveryFinished(delivery.id);
      }
      return { _tag: "done" as const };
    }
    const previous = snapshots.get(openbotThreadId);
    const earlier = previous?.messages.filter((message) => message.turnId !== turn.turnId) ?? [];
    const completed = toConversationSnapshot(agentId, openbotThreadId, ended.messages);
    const snapshot = {
      ...completed,
      messages: [...earlier, ...completed.messages],
      revision: (previous?.revision ?? 0) + 1,
    };
    progress.delete(openbotThreadId);
    snapshots.set(openbotThreadId, snapshot);
    service.event({ type: "conversation", snapshot });
    if (failure !== undefined) {
      yield* failDelivery(context, failure, {
        turnId: turn.turnId,
        modelSelection: selection,
        startedAt: turnStartedAt,
      });
      return { _tag: "done" as const };
    }
    const selectionKey = selection !== null ? selectionKeyOf(selection) : "";
    const retriedKeys = emptyRetries.get(context.delivery.id);
    if (
      !retriedKeys?.has(selectionKey) &&
      turns.shouldRetryEmptyTurn(turn.turnId, ended.status, ended.messages)
    ) {
      const retry = yield* service.keepForRetry(context.delivery.id, null);
      if (retry === "scheduled") {
        emptyRetries.delete(context.delivery.id);
        mailbox.setStatus(context.delivery.id, "interrupted", { turnId: turn.turnId });
        return { _tag: "done" as const };
      }
      if (retry === "requeue") {
        const nextTried = retriedKeys ?? new Set<string>();
        nextTried.add(selectionKey);
        emptyRetries.set(context.delivery.id, nextTried);
        mailbox.setStatus(context.delivery.id, "queued", { turnId: turn.turnId });
        return { _tag: "done" as const };
      }
    }
    emptyRetries.delete(context.delivery.id);
    mailbox.setStatus(context.delivery.id, ended.status, { turnId: turn.turnId });
    service.event({
      type: "turn-completed",
      agentId,
      threadId: openbotThreadId,
      turnId: turn.turnId,
      status: ended.status,
    });
    const channelAnswer =
      ended.status == "completed" && !turns.quietTurn(turn.turnId)
        ? ended.messages.findLast(
            (item) =>
              item.turnId == turn.turnId &&
              !item.streaming &&
              item.phase != "commentary" &&
              item.text.trim().length > 0,
          )
        : undefined;
    channels.recordDeliveryAnswer({
      agentId,
      deliveryId: context.delivery.id,
      turnId: turn.turnId,
      text: channelAnswer?.text ?? null,
      status: ended.status,
      modelSelection: selection,
      startedAt: turnStartedAt,
    });
    if (context.channelId !== undefined) {
      const externalReq = resolveExternalChannelRequest(context.channelId, context.taskId);
      if (externalReq !== null) {
        const boundRoute = yield* claimChannelExternalRoute(externalReq);
        if (boundRoute !== null) {
          if (ended.status === "completed") {
            if (channelAnswer && !isNoUpdateText(channelAnswer.text)) {
              yield* channels.externalImBridge
                .deliverFinalWithRetry({
                  bindingKey: externalReq.bindingKey,
                  connectionId: boundRoute.connectionId,
                  agentId,
                  outcome: "completed",
                  text: channelAnswer.text,
                  replaceMessageId: channels.externalImBridge.statusMessageIdFor(
                    externalReq.bindingKey,
                  ),
                  messaging: channels.messaging,
                })
                .pipe(Effect.ignore);
            } else {
              yield* notifyExternalStatus(externalReq.bindingKey, { type: "completed" });
            }
          } else {
            yield* notifyExternalStatus(externalReq.bindingKey, {
              type: ended.status === "interrupted" ? "stopped" : "failed",
            });
          }
        }
      }
    }
    return { _tag: "done" as const };
  });

  const startTurn = Effect.fn("DeliveryRunner.startTurn")(function* (
    context: DeliveryContext,
    runIn: "chat" | "thread",
    tried: Set<string>,
    overrideSelection?: ModelSelection,
    failoverOffset = 0,
  ) {
    const agentId = context.delivery.recipientAgentId;
    if (context.channelId === undefined) {
      const bot = bots.profile(agentId);
      if (bot === undefined) return yield* channelFailure(`Bot ${agentId} is not registered.`);
      const { delivery } = context;
      const isSelfTaskReport =
        context.senderTaskId !== undefined &&
        delivery.sender.kind === "agent" &&
        delivery.sender.agentId === delivery.recipientAgentId;
      const direct =
        context.senderTaskId !== undefined && delivery.sender.kind == "agent" && !isSelfTaskReport;
      const routine = delivery.sender.kind == "routine";
      let claimedExternalDeliveryKey: string | null = null;
      let claimedExternalDelivery: {
        readonly connectionId: string;
        readonly chatId: string;
        readonly senderId: string | null;
      } | null = null;
      if (delivery.sender.kind === "user" && !context.localScript) {
        channels.externalImBridge.markQueuedDeliveryStarted(delivery.id);
        const deliveryRouteKey = `delivery:${delivery.id}`;
        const claimed = yield* claimDmExternalRoute(delivery.id, agentId, delivery.text);
        if (claimed !== null) {
          claimedExternalDeliveryKey = deliveryRouteKey;
          claimedExternalDelivery = {
            connectionId: claimed.connectionId,
            chatId: claimed.chatId,
            senderId: claimed.senderId,
          };
          yield* channels.externalImBridge
            .startRun({
              bindingKey: deliveryRouteKey,
              agentId,
              agentName: bot.name,
              deliveryId: delivery.id,
              requesterId: claimed.senderId,
              messaging: channels.messaging,
              onStop: () =>
                Effect.sync(() => {
                  mailbox.setStatus(delivery.id, "interrupted", { error: "Stopped by user." });
                }),
            })
            .pipe(Effect.ignore);
        }
      }
      const recoverable = direct || isSelfTaskReport || routine || context.localScript;
      const choice = overrideSelection === undefined && recoverable ? limits.take(bot, true) : null;
      if (choice?._tag == "held") {
        if (claimedExternalDeliveryKey !== null) {
          yield* notifyExternalStatus(claimedExternalDeliveryKey, { type: "stopped" });
        }
        mailbox.setStatus(delivery.id, "queued");
        yield* wakeAt(choice.until);
        return;
      }
      const sender =
        delivery.sender.kind == "agent" ? bots.get(delivery.sender.agentId) : undefined;
      const agentTask = context.taskId ? channels.agentTasks.get(context.taskId) : null;
      const existingTaskThread = agentTask
        ? links.get(agentTask.threadId)?.t3ThreadId
        : context.taskId;
      const mainChatThread =
        isSelfTaskReport && existingTaskThread === undefined
          ? yield* threads.routineChats(bot.projectId, null, "chat").pipe(
              Effect.map((destination) => destination.threadId),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      const targetThread = existingTaskThread ?? mainChatThread;
      let prompt =
        direct && delivery.sender.kind == "agent"
          ? yield* encodeDirectMessage({
              senderAgentId: delivery.sender.agentId,
              senderName: sender?.name,
              messageId: delivery.messageId,
              replyToMessageId: delivery.replyToMessageId,
              expectsReply: delivery.expectsReply,
              text: delivery.text,
            }).pipe(Effect.mapError(channelFailure))
          : delivery.text;
      if (agentTask && agentTask.origin === "branch" && existingTaskThread === undefined) {
        const taskHistory = channels.agentTasks.messages(agentTask.id);
        const priorHistory =
          taskHistory.length > 0 &&
          taskHistory.at(-1)?.role === "user" &&
          taskHistory.at(-1)?.text.trim() === delivery.text.trim()
            ? taskHistory.slice(0, -1)
            : taskHistory;
        if (priorHistory.length > 0) {
          const historyLines = priorHistory
            .map(
              (entry) =>
                `[${entry.role === "assistant" ? bot.name : entry.role === "system" ? "System" : "User"}]: ${entry.text}`,
            )
            .join("\n\n");
          prompt = `Context copied from the parent thread before this branch:\n\n${historyLines}\n\n---\nNew request on this branch:\n${prompt}`;
        }
      }
      let selection: ModelSelection | null =
        overrideSelection ??
        (choice?._tag == "backup"
          ? choice.selection
          : targetThread === undefined || (recoverable && delivery.turnId)
            ? choice?._tag == "own"
              ? choice.selection
              : bot.modelSelection
            : null);
      const maxAttempts = limits.failoverBudget(bot, selection ?? bot.modelSelection);
      let attempt = failoverOffset;
      while (true) {
        const key =
          attempt > 0
            ? `openbot-failover:${delivery.id}:${attempt}`
            : delivery.turnId && recoverable
              ? `openbot-retry:${delivery.id}:${delivery.turnId}`
              : `openbot-delivery:${delivery.id}`;
        const started = yield* Effect.result(
          threads.start({
            key,
            thread: targetThread,
            threadKey: agentTask
              ? agentTask.threadId
              : isSelfTaskReport
                ? `openbot-main-chat:${agentId}`
                : `openbot-return:${context.delivery.id}`,
            bot,
            modelSelection: selection,
            teammateMessage: direct,
            ...(context.localScript ? { localScript: true as const } : {}),
            ...(delivery.sender.kind == "routine"
              ? {
                  routine: {
                    deliveryId: delivery.id,
                    id: delivery.sender.routineId,
                    runIn,
                  },
                }
              : {}),
            title:
              agentTask !== null
                ? agentTask.title
                : delivery.sender.kind == "routine"
                  ? delivery.sender.routineName
                  : sender && direct
                    ? sender.name
                    : bot.name,
            prompt,
            attachments:
              context.managedAttachments.length > 0
                ? context.managedAttachments.map(toChatAttachment)
                : mailbox.deliveryAttachments(delivery.id).map(toChatAttachment),
          }),
        );
        if (Result.isSuccess(started)) {
          const turn = started.success;
          const dmSource =
            claimedExternalDelivery !== null
              ? "external"
              : delivery.sender.kind === "routine"
                ? "routine"
                : context.localScript
                  ? "workflow"
                  : delivery.sender.kind === "agent"
                    ? "agent"
                    : "person";
          const dmRequesterId =
            claimedExternalDelivery?.senderId ??
            (delivery.sender.kind === "user" &&
            "userId" in delivery.sender &&
            typeof delivery.sender.userId === "string"
              ? delivery.sender.userId
              : null);
          channels.markTurnStarted(turn.turnId, {
            threadId: turn.threadId,
            agentId,
            requesterId: dmRequesterId,
            requesterIds: dmRequesterId ? [dmRequesterId] : [],
            source: dmSource,
            externalConnectionId: claimedExternalDelivery?.connectionId ?? null,
            externalChatId: claimedExternalDelivery?.chatId ?? null,
          });
          channels.computerUse.agentTurnStarted(agentId, turn.threadId);
          limits.recordContextCharacters(turn.threadId, prompt.length);
          turns.begin(turn.turnId);
          const startedAt = clock.currentTimeMillisUnsafe();
          active.set(turn.threadId, {
            agentId,
            threadId: agentTask ? agentTask.threadId : turn.threadId,
            turnId: turn.turnId,
            channelId: undefined,
            observedRunIds: new Set([turn.turnId]),
            observedToolSteps: new Set(),
            toolSteps: new Map(),
            latestPlan: null,
            maxTurnsExceeded: false,
            startedAt,
            ...(delivery.sender.kind === "user" &&
            !context.localScript &&
            claimedExternalDelivery === null
              ? {
                  followUpUserMessage: {
                    id: delivery.messageId || delivery.id,
                    text: delivery.text,
                    createdAt: delivery.createdAt,
                    senderMemberId: dmRequesterId ?? OPENBOT_LOCAL_MEMBER_ID,
                    ...(delivery.replyToMessageId
                      ? { replyToMessageId: delivery.replyToMessageId }
                      : {}),
                  },
                }
              : {}),
          });
          if (agentTask) {
            links.put({ openbotThreadId: agentTask.threadId, t3ThreadId: turn.threadId, agentId });
            channels.agentTasks.markRunning(agentTask.id, turn.turnId);
            activeTaskTurns.set(turn.threadId, { taskId: agentTask.id, turnId: turn.turnId });
          }
          if (claimedExternalDeliveryKey !== null) {
            channels.externalImBridge.attachThread(
              claimedExternalDeliveryKey,
              turn.threadId,
              turn.turnId,
              () =>
                threads
                  .interrupt({ threadId: turn.threadId, turnId: turn.turnId })
                  .pipe(Effect.ignore),
            );
          }
          mailbox.setStatus(context.delivery.id, "running", {
            turnId: turn.turnId,
            taskId: agentTask ? agentTask.id : turn.threadId,
          });
          return {
            openbotThreadId: null as string | null,
            turn,
            selection: selection ?? bot.modelSelection,
          };
        }
        const error = started.failure;
        const failedSelection = selection ?? bot.modelSelection;
        if (!failedSelection) return yield* error;
        if (isUsageLimitError(error.reason)) {
          tried.add(selectionKeyOf(failedSelection));
          const resetAt = parseUsageLimitResetAt(error.reason);
          const until = limits.recordUsageLimit(failedSelection, resetAt);
          const nowMs = clock.currentTimeMillisUnsafe();
          limits.recordFailure(failedSelection, {
            failureClass: "usage_limit",
            resetDelayMs: Math.max(1, until - nowMs),
            reason: error.reason,
          });
          yield* wakeAt(until);
          const autoNext =
            attempt + 1 < maxAttempts
              ? limits.failoverForLimit(bot, failedSelection, { resetAt, tried })
              : null;
          const next =
            autoNext ??
            (yield* offerManualBackupSwitch(bot, failedSelection, until, tried, context.taskId));
          if (next === null) {
            yield* Effect.logWarning("All pool accounts exhausted for bot delivery start.", {
              agentId,
              deliveryId: delivery.id,
              failedInstanceId: failedSelection.instanceId,
              model: failedSelection.model,
              attempts: attempt + 1,
              reason: error.reason,
            });
            return yield* error;
          }
          yield* Effect.logInfo("Failing over bot delivery start after usage limit.", {
            agentId,
            deliveryId: delivery.id,
            fromInstanceId: failedSelection.instanceId,
            fromModel: failedSelection.model,
            toInstanceId: next.instanceId,
            toModel: next.model,
            attempt: attempt + 1,
          });
          selection = next;
          attempt += 1;
          continue;
        }
        if (isEarlyTransientProviderError(error.reason)) {
          const next = yield* attemptEarlyProviderFailover(
            context,
            null,
            failedSelection,
            tried,
            error.reason,
          );
          if (next !== null) {
            selection = next;
            attempt += 1;
            continue;
          }
        } else {
          const failureClass = classifyProviderFailureClass(error.reason);
          if (failureClass !== null) {
            limits.recordFailure(failedSelection, { failureClass, reason: error.reason });
          }
        }
        return yield* error;
      }
    }
    const agentBot = bots.profile(agentId);
    if (agentBot === undefined) return yield* channelFailure(`Bot ${agentId} is not registered.`);
    const externalChannelReq = resolveExternalChannelRequest(context.channelId, context.taskId);
    let claimedExternalChannelKey: string | null = null;
    let claimedExternalChannel: {
      readonly connectionId: string;
      readonly chatId: string;
      readonly senderId: string | null;
    } | null = null;
    if (externalChannelReq !== null) {
      const claimed = yield* claimChannelExternalRoute(externalChannelReq);
      if (claimed !== null) {
        claimedExternalChannelKey = externalChannelReq.bindingKey;
        claimedExternalChannel = {
          connectionId: claimed.connectionId,
          chatId: claimed.chatId,
          senderId: claimed.senderId,
        };
        yield* channels.externalImBridge
          .startRun({
            bindingKey: externalChannelReq.bindingKey,
            agentId,
            agentName: agentBot.name,
            deliveryId: context.delivery.id,
            requesterId: claimed.senderId,
            messaging: channels.messaging,
            onStop: () =>
              Effect.sync(() => {
                mailbox.setStatus(context.delivery.id, "interrupted", {
                  error: "Stopped by user.",
                });
              }),
          })
          .pipe(Effect.ignore);
      }
    }
    const choice = limits.take(agentBot);
    if (choice._tag === "none") {
      return yield* channelFailure(`${agentBot.name} has no model. Choose one in its settings.`);
    }
    if (choice._tag === "held") {
      if (claimedExternalChannelKey !== null) {
        yield* notifyExternalStatus(claimedExternalChannelKey, { type: "stopped" });
      }
      if (yield* holdForLimit(context, {})) return;
      return yield* channelFailure(`${agentBot.name} is at its usage limit.`);
    }
    if (choice._tag === "own" && onBackup.delete(agentId)) {
      service.noteModelSwitch(
        agentId,
        `Usage limit ended. Switched back to ${choice.selection.model}.`,
        "model-switch:usage-limit-ended",
      );
    }
    const contextThreadId = service.store.context(context.channelId, agentId).threadId;
    const linked = links.get(contextThreadId)?.t3ThreadId;
    if (linked === undefined) {
      sessions.delete(contextThreadId);
      limits.resetContextCharacters(contextThreadId);
    } else {
      const currentSession = yield* threads.session(linked);
      sessions.set(contextThreadId, currentSession);
      limits.syncContextSession(contextThreadId, currentSession.key);
    }
    const packet = yield* service.prepare(context);
    if (packet === null) {
      if (claimedExternalChannelKey !== null) {
        yield* notifyExternalStatus(claimedExternalChannelKey, { type: "stopped" });
      }
      mailbox.setStatus(context.delivery.id, "interrupted", {
        error: "The channel was deleted before starting.",
      });
      return;
    }
    const bot = agentBot;
    const channel = context.channelId ? service.store.get(context.channelId) : null;
    const thread = links.get(packet.threadId)?.t3ThreadId;
    // A started-over thread keeps nothing from the T3 thread it left.
    if (thread === undefined) {
      snapshots.delete(packet.threadId);
      limits.resetContextCharacters(packet.threadId);
    }
    const generation = links.generation(packet.threadId);
    const before = sessions.get(packet.threadId);
    const delta = service.delta(context.delivery.id);
    const hostPolicies = channels.adminPolicies.turnPromptBlock();
    const developerBlocks = yield* channels.buildTurnContext({
      threadKey: packet.threadId,
      agentId,
      inChannel: true,
      messageText: delta?.text ?? packet.text,
    });
    const essentialMemories = channels.isOpenBotMemoryActive(agentId)
      ? channels.botMemories.essentialBlock(agentId)
      : null;
    const assignment = service.store.assignmentForDelivery(context.delivery.id);
    const task = assignment ? service.store.task(assignment.channelId, assignment.taskId) : null;
    const backupFallback =
      overrideSelection === undefined && task?.retry?.fallback === "backup"
        ? limits.chooseBackup(bot)
        : null;
    let selection = overrideSelection ?? backupFallback ?? choice.selection;
    const maxAttempts = limits.failoverBudget(bot, selection);
    let attempt = failoverOffset;
    while (true) {
      // Only the provider conversation that read the earlier history can take just the new part.
      const sendsDelta =
        delta !== undefined &&
        service.sendsDelta(
          context.delivery.id,
          before !== undefined && before.instanceId == selection.instanceId ? before.key : "",
        );
      const text = sendsDelta ? delta.text : packet.text;
      const prefixParts = [hostPolicies, ...developerBlocks, essentialMemories].filter(
        (part): part is string => part !== null && part.length > 0,
      );
      const prompt = prefixParts.length > 0 ? `${prefixParts.join("\n\n")}\n\n${text}` : text;
      let pendingChannelT3ThreadId: string | undefined;
      const started = yield* Effect.result(
        threads
          .start({
            key:
              attempt > 0
                ? context.delivery.turnId
                  ? `openbot-delivery:${context.delivery.id}:retry:${context.delivery.turnId}:failover:${attempt}`
                  : `openbot-delivery:${context.delivery.id}:failover:${attempt}`
                : context.delivery.turnId
                  ? `openbot-delivery:${context.delivery.id}:retry:${context.delivery.turnId}`
                  : `openbot-delivery:${context.delivery.id}`,
            thread,
            threadKey: `openbot-thread:${packet.threadId}${generation > 0 ? `:${generation}` : ""}`,
            bot,
            modelSelection: selection,
            title: channel ? `${bot.name} · #${channel.name}` : bot.name,
            prompt,
            attachments: mailbox.deliveryAttachments(context.delivery.id).map(toChatAttachment),
            onThreadId: (launchedThreadId) => {
              pendingChannelT3ThreadId = launchedThreadId;
              channels.markPendingChannelWorkThread(launchedThreadId);
            },
          })
          .pipe(
            Effect.tap((turn) =>
              Effect.sync(() => {
                links.put({
                  openbotThreadId: packet.threadId,
                  t3ThreadId: turn.threadId,
                  agentId,
                });
              }),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (pendingChannelT3ThreadId !== undefined) {
                  channels.clearPendingChannelWorkThread(pendingChannelT3ThreadId);
                }
              }),
            ),
          ),
      );
      if (Result.isSuccess(started)) {
        const turn = started.success;
        const channelSource =
          claimedExternalChannel !== null
            ? "external"
            : context.delivery.sender.kind === "routine"
              ? "routine"
              : context.localScript
                ? "workflow"
                : context.delivery.sender.kind === "agent"
                  ? "agent"
                  : "person";
        const channelRequesterId =
          claimedExternalChannel?.senderId ??
          (context.delivery.sender.kind === "user" &&
          "userId" in context.delivery.sender &&
          typeof context.delivery.sender.userId === "string"
            ? context.delivery.sender.userId
            : null);
        channels.markTurnStarted(turn.turnId, {
          threadId: turn.threadId,
          agentId,
          requesterId: channelRequesterId,
          requesterIds: channelRequesterId ? [channelRequesterId] : [],
          source: channelSource,
          externalConnectionId: claimedExternalChannel?.connectionId ?? null,
          externalChatId: claimedExternalChannel?.chatId ?? null,
        });
        channels.computerUse.agentTurnStarted(agentId, turn.threadId);
        turns.begin(turn.turnId);
        const startedAt = clock.currentTimeMillisUnsafe();
        active.set(turn.threadId, {
          agentId,
          threadId: packet.threadId,
          turnId: turn.turnId,
          channelId: context.channelId,
          observedRunIds: new Set([turn.turnId]),
          observedToolSteps: new Set(),
          toolSteps: new Map(),
          latestPlan: null,
          maxTurnsExceeded: false,
          startedAt,
        });
        if (claimedExternalChannelKey !== null) {
          channels.externalImBridge.attachThread(
            claimedExternalChannelKey,
            turn.threadId,
            turn.turnId,
            () =>
              threads
                .interrupt({ threadId: turn.threadId, turnId: turn.turnId })
                .pipe(Effect.ignore),
          );
        }
        yield* Effect.gen(function* () {
          mailbox.setStatus(context.delivery.id, "running", { turnId: turn.turnId });
          const after = yield* threads.session(turn.threadId);
          sessions.set(packet.threadId, after);
          limits.recordContextCharacters(packet.threadId, prompt.length, after.key);
          yield* service.accepted(context.delivery.id, after.key, turn.turnId);
        }).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (active.get(turn.threadId)?.turnId === turn.turnId) {
                active.delete(turn.threadId);
              }
              progress.delete(packet.threadId);
              turns.finish(turn.turnId, "failed");
            }),
          ),
        );
        return {
          openbotThreadId: packet.threadId,
          turn,
          selection,
        };
      }
      const error = started.failure;
      if (isUsageLimitError(error.reason)) {
        tried.add(selectionKeyOf(selection));
        const resetAt = parseUsageLimitResetAt(error.reason);
        const until = limits.recordUsageLimit(selection, resetAt);
        const nowMs = clock.currentTimeMillisUnsafe();
        limits.recordFailure(selection, {
          failureClass: "usage_limit",
          resetDelayMs: Math.max(1, until - nowMs),
          reason: error.reason,
        });
        yield* wakeAt(until);
        const autoNext =
          attempt + 1 < maxAttempts
            ? limits.failoverForLimit(bot, selection, { resetAt, tried })
            : null;
        const next =
          autoNext ?? (yield* offerManualBackupSwitch(bot, selection, until, tried, thread));
        if (next === null) {
          yield* Effect.logWarning("All pool accounts exhausted for channel delivery start.", {
            agentId,
            deliveryId: context.delivery.id,
            failedInstanceId: selection.instanceId,
            model: selection.model,
            attempts: attempt + 1,
            reason: error.reason,
          });
          return yield* error;
        }
        yield* Effect.logInfo("Failing over channel delivery start after usage limit.", {
          agentId,
          deliveryId: context.delivery.id,
          fromInstanceId: selection.instanceId,
          fromModel: selection.model,
          toInstanceId: next.instanceId,
          toModel: next.model,
          attempt: attempt + 1,
        });
        selection = next;
        attempt += 1;
        continue;
      }
      if (isEarlyTransientProviderError(error.reason)) {
        const next = yield* attemptEarlyProviderFailover(
          context,
          packet.threadId,
          selection,
          tried,
          error.reason,
        );
        if (next !== null) {
          selection = next;
          attempt += 1;
          continue;
        }
      } else {
        const failureClass = classifyProviderFailureClass(error.reason);
        if (failureClass !== null) {
          limits.recordFailure(selection, { failureClass, reason: error.reason });
        }
      }
      return yield* error;
    }
  });

  const resumable = (context: DeliveryContext) => {
    const turnId = context.delivery.turnId;
    const selection = bots.profile(context.delivery.recipientAgentId)?.modelSelection ?? null;
    if (context.channelId === undefined) {
      if (context.delivery.status !== "running" || !turnId || !context.taskId) return undefined;
      const agentTask = channels.agentTasks.get(context.taskId);
      const resolvedThreadId = agentTask
        ? links.get(agentTask.threadId)?.t3ThreadId
        : context.taskId;
      if (!resolvedThreadId) return undefined;
      if (agentTask) {
        activeTaskTurns.set(resolvedThreadId, { taskId: agentTask.id, turnId });
      }
      return {
        openbotThreadId: null as string | null,
        turn: { threadId: resolvedThreadId, turnId },
        selection,
      };
    }
    const openbotThreadId = service.store
      .contexts(context.channelId)
      .find((candidate) => candidate.agentId == context.delivery.recipientAgentId)?.threadId;
    const link = openbotThreadId === undefined ? undefined : links.get(openbotThreadId);
    return context.delivery.status === "running" && turnId && link
      ? {
          openbotThreadId: link.openbotThreadId,
          turn: { threadId: link.t3ThreadId, turnId },
          selection,
        }
      : undefined;
  };

  const run = (
    context: DeliveryContext,
    done: Deferred.Deferred<void>,
    runIn: "chat" | "thread",
  ): Effect.Effect<void> => {
    const tried = new Set<string>();
    const resumed = resumable(context);
    const bot = bots.profile(context.delivery.recipientAgentId);
    const maxAttempts = bot ? limits.failoverBudget(bot, bot.modelSelection) : 1;
    const started = startTurn(context, runIn, tried).pipe(
      Effect.catch((failure) => {
        const provider = bots.driverOf(context.delivery.recipientAgentId) ?? "codex";
        if (
          context.delivery.sender.kind == "routine" &&
          !context.delivery.turnId &&
          isEarlyTransientProviderError(reasonOf(failure)) &&
          channels.agentRoutines.startRetry.schedule(
            context.delivery.id,
            context.delivery.recipientAgentId,
            provider,
          )
        ) {
          mailbox.setStatus(context.delivery.id, "queued", {
            error: null,
            turnId: null,
          });
          return Effect.undefined;
        }
        return failDelivery(context, reasonOf(failure)).pipe(Effect.as(undefined));
      }),
    );
    return (resumed ? Effect.succeed(resumed) : started).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (context.delivery.sender.kind == "routine")
            channels.agentRoutines.reconcile(context.delivery.recipientAgentId);
          starts.delete(context.delivery.id);
          Deferred.doneUnsafe(done, Effect.void);
        }),
      ),
      Effect.flatMap((initial) =>
        Effect.gen(function* () {
          let current = initial;
          let failoverAttempt = 0;
          while (current !== undefined) {
            const { turn, openbotThreadId, selection } = current;
            if (active.get(turn.threadId)?.turnId !== turn.turnId) {
              const startedAt = clock.currentTimeMillisUnsafe();
              active.set(turn.threadId, {
                agentId: context.delivery.recipientAgentId,
                threadId: openbotThreadId ?? turn.threadId,
                turnId: turn.turnId,
                channelId: context.channelId,
                observedRunIds: new Set([turn.turnId]),
                observedToolSteps: new Set(),
                toolSteps: new Map(),
                latestPlan: null,
                maxTurnsExceeded: false,
                startedAt,
              });
            }
            const outcome = yield* follow(context, openbotThreadId, turn, selection, tried).pipe(
              Effect.catch((failure) => {
                turns.finish(turn.turnId, "failed");
                finishBotMemories(turn.turnId, "failed", active.get(turn.threadId)?.observedRunIds);
                return failDelivery(context, reasonOf(failure), {
                  turnId: turn.turnId,
                  modelSelection: selection,
                }).pipe(Effect.as({ _tag: "done" as const }));
              }),
              Effect.ensuring(
                Effect.gen(function* () {
                  const finished = active.get(turn.threadId);
                  if (finished !== undefined) {
                    channels.computerUse.agentTurnEnded(finished.agentId, turn.threadId);
                    recordPriorRuns(turn.threadId, finished.observedRunIds);
                  }
                  finishBotMemories(turn.turnId, "interrupted", finished?.observedRunIds);
                  active.delete(turn.threadId);
                  if (openbotThreadId !== null) progress.delete(openbotThreadId);
                  turns.finish(turn.turnId, "interrupted");
                  if (context.channelId !== undefined) {
                    channels.settleGeminiLiveChannelOps(context.channelId, {
                      status: "interrupted",
                      turnId: turn.turnId,
                    });
                    yield* PubSub.publish(channels.events, {
                      type: "turnActivity",
                      channelId: context.channelId,
                    });
                  }
                }),
              ),
            );
            if (outcome._tag === "done") return;
            failoverAttempt += 1;
            const liveBot = bots.profile(context.delivery.recipientAgentId);
            const liveMaxAttempts = liveBot
              ? limits.failoverBudget(liveBot, liveBot.modelSelection)
              : maxAttempts;
            if (failoverAttempt >= Math.max(maxAttempts, liveMaxAttempts)) {
              yield* failDelivery(context, "All provider accounts reached their usage limit.");
              return;
            }
            current = yield* startTurn(
              context,
              runIn,
              tried,
              outcome.selection,
              failoverAttempt,
            ).pipe(
              Effect.catch((failure) =>
                failDelivery(context, reasonOf(failure)).pipe(Effect.as(undefined)),
              ),
            );
          }
        }),
      ),
      Effect.catch((failure) =>
        Effect.logError("A channel delivery's failure could not be recorded.", failure),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          const agentId = context.delivery.recipientAgentId;
          if (context.delivery.sender.kind == "routine") {
            channels.agentRoutines.reconcile(agentId);
            channels.agentRoutines.waitDeliveryEnded(agentId, context.delivery.id);
            runFork(
              channels.flows.sweep().pipe(Effect.andThen(channels.routineResults.triggerSweep())),
            );
            runFork(channels.workflows.sweep());
          } else if (context.delivery.sender.kind == "agent") {
            runFork(channels.routineResults.triggerSweep());
          }
          channels.externalImBridge.markQueuedDeliveryFinished(context.delivery.id);
          const held = lanes.get(agentId);
          held?.delete(laneOf(context, runIn));
          if (!held?.size) lanes.delete(agentId);
          service.event({ type: "queue-changed", snapshot: { agentId, deliveries: [] } });
          if (!isSafeModeActive()) {
            runFork(scan);
            if (context.channelId === undefined)
              runFork(
                service
                  .wake()
                  .pipe(
                    Effect.catch((error) =>
                      Effect.logError("Could not resume channel work.", error),
                    ),
                  ),
              );
          }
        }),
      ),
    );
  };

  const take = Effect.fn("DeliveryRunner.take")((context: DeliveryContext) => {
    if (isSafeModeActive()) return Effect.void;
    if (channels.queueControls.isEditing(context.delivery.id)) return Effect.void;
    if (channels.agentRoutines.startRetry.waiting(context.delivery.id)) return Effect.void;
    const agentId = context.delivery.recipientAgentId;
    if (context.delivery.status == "queued" && !channels.memoryHold.mayDrain(agentId)) {
      channels.memoryHold.held(agentId);
      return Effect.void;
    }
    const sender = context.delivery.sender;
    const runIn =
      sender.kind == "routine"
        ? (channels.agentRoutines.getRecord(agentId, sender.routineId)?.runIn ?? "chat")
        : "chat";
    const lane = laneOf(context, runIn);
    if (
      (context.senderTaskId || context.localScript || context.delivery.sender.kind == "routine") &&
      context.delivery.status == "queued"
    ) {
      const bot = bots.profile(agentId);
      if (bot && limits.choose(bot, true)._tag == "held") return Effect.void;
    }
    const held = lanes.get(agentId) ?? new Set<string>();
    if (held.has(lane) || (context.delivery.status == "queued" && atCapacity(agentId)))
      return Effect.void;
    held.add(lane);
    lanes.set(agentId, held);
    if (context.delivery.status === "queued") mailbox.setStatus(context.delivery.id, "starting");
    const done = Deferred.makeUnsafe<void>();
    starts.set(context.delivery.id, { agentId: context.delivery.recipientAgentId, done });
    inFlightDeliveries.add(context.delivery.id);
    const releaseMemoryReservation = channels.memoryHold.reserveTurn();
    return Effect.forkIn(
      run(context, done, runIn).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inFlightDeliveries.delete(context.delivery.id);
            releaseMemoryReservation();
          }),
        ),
      ),
      scope,
    ).pipe(Effect.asVoid);
  });

  const scan: Effect.Effect<void> = taking.withPermits(1)(
    Effect.suspend(() =>
      isSafeModeActive() ? Effect.void : Effect.forEach(mailbox.queued(), take, { discard: true }),
    ),
  );

  channels.bootRecovery.setTurnInspector(
    (context) =>
      Effect.sync(() => {
        if (starts.has(context.delivery.id) || inFlightDeliveries.has(context.delivery.id)) {
          return {
            status: "running" as const,
            ...(context.delivery.turnId ? { turnId: context.delivery.turnId } : {}),
          };
        }
        for (const running of active.values()) {
          if (
            running.agentId === context.delivery.recipientAgentId &&
            context.delivery.turnId &&
            running.turnId === context.delivery.turnId
          ) {
            return { status: "running" as const, turnId: running.turnId };
          }
        }
        return null;
      }),
    (agentId, threadId, turnId) => {
      for (const running of active.values()) {
        if (
          running.agentId === agentId &&
          (running.threadId === threadId || running.turnId === turnId)
        ) {
          return true;
        }
      }
      return false;
    },
  );

  const recover = Effect.fn("DeliveryRunner.recover")(function* () {
    if (isSafeModeActive()) return;
    yield* taking.withPermits(1)(
      Effect.gen(function* () {
        for (const link of links.all()) {
          const messages = yield* threads
            .read(link.t3ThreadId)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<TurnMessage> => []));
          remember(link.agentId, link.openbotThreadId, messages);
        }
        for (const reset of limits.resets()) yield* wakeAt(reset);
        yield* service.recover().pipe(Effect.mapError(channelFailure));
        yield* Effect.forEach(mailbox.unfinished(), take, { discard: true });
      }),
    );
    yield* channels.bootRecovery.runBootRecovery().pipe(Effect.ignore);
    for (const bot of bots.all()) channels.agentRoutines.reconcile(bot.id);
    yield* channels.flows.sweep();
    yield* channels.bootRecovery.startPeriodicMaintenance().pipe(Effect.ignore);
    yield* channels.workflows.sweep();
    yield* scan;
  });

  const releaseQuestions = Effect.fn("DeliveryRunner.releaseQuestions")(
    (threadId: string, turnId: string) =>
      threads
        .releaseQuestions({ threadId, turnId })
        .pipe(
          Effect.catch((failure) =>
            Effect.logError("Could not release a channel question.", failure),
          ),
        ),
  );

  channels.bindContextCompactor((threadId, key) =>
    threads.compact({ key, threadId }).pipe(Effect.ignore),
  );

  channels.runWith({
    chatBoundary: threads.chatBoundary,
    chatCleared: reviews.chatCleared,
    localAttention: threads.localAttention,
    readReplies: threads.read,
    chatMessages: threads.chatMessages,
    searchBotDms: (input) =>
      threads.searchBotDms ? threads.searchBotDms(input) : Effect.succeed([]),
    routineChats: threads.routineChats,
    reviewChat: threads.reviewChat,
    loadedSnapshot: (threadId) => progress.get(threadId) ?? snapshots.get(threadId),
    // Only wait for acceptance. Waiting for completion here would block deletion on a running bot.
    awaitDrain: (agentId) =>
      Effect.forEach(
        [...starts.values()].filter((start) => start.agentId === agentId),
        (start) => Deferred.await(start.done),
        { discard: true },
      ),
    settleUnconfirmedStart: (deliveryId) => {
      const start = starts.get(deliveryId);
      return start ? Deferred.await(start.done) : Effect.void;
    },
    forgetThread: Effect.fn("DeliveryRunner.forgetThread")(function* (
      threadId,
      keepChannel = false,
    ) {
      for (const id of links.workThreads(threadId)) {
        const dropped = active.get(id);
        yield* threads.remove(id).pipe(Effect.mapError(channelFailure));
        active.delete(id);
        priorRunIds.delete(id);
        if (dropped?.channelId !== undefined) {
          turns.finish(dropped.turnId, "interrupted");
          yield* PubSub.publish(channels.events, {
            type: "turnActivity",
            channelId: dropped.channelId,
          });
        }
      }
      links.forget(threadId, keepChannel);
      sessions.delete(threadId);
      limits.resetContextCharacters(threadId);
      progress.delete(threadId);
      snapshots.delete(threadId);
    }),
    retireThread: (threadId, t3ThreadId) => {
      if (t3ThreadId !== undefined) priorRunIds.delete(t3ThreadId);
      sessions.delete(threadId);
      limits.resetContextCharacters(threadId);
      progress.delete(threadId);
      snapshots.delete(threadId);
    },
    threadOpen: (threadId) =>
      threads.isThreadOpen(threadId).pipe(Effect.orElseSucceed(() => false)),
    releaseQuestions: (agentId, threadId, turnId) => {
      const link = links.get(threadId);
      if (link?.agentId !== agentId) return;
      runFork(releaseQuestions(link.t3ThreadId, turnId));
    },
    // OpenBot's `contextInputCharacters`: twice the model context window in characters, capped at 120k.
    contextCharacters: (threadId) =>
      limits.remainingContextCharacters(
        threadId,
        sessions.get(threadId)?.contextTokens ?? null,
        CHANNEL_CONTEXT_CHARACTERS,
      ),
    schedule: () => {
      runFork(scan);
    },
    busy: (agentId, channelId) =>
      lanes.get(agentId)?.has(`channel:${channelId}`) || atCapacity(agentId),
    runningTasks: (agentId) =>
      [...(lanes.get(agentId) ?? [])].filter((key) => key.startsWith("task:")).length,
    interruptTask: (threadId, turnId) =>
      threads.interrupt({ threadId, turnId }).pipe(Effect.mapError(channelFailure)),
    interrupt: (_agentId, turnId, threadId) => {
      const link = links.get(threadId);
      return link === undefined
        ? Effect.void
        : threads
            .interrupt({ threadId: link.t3ThreadId, turnId })
            .pipe(Effect.mapError(channelFailure));
    },
    steer: Effect.fn("DeliveryRunner.steer")(function* (threadId, turnId, messageId, text) {
      const link = links.get(threadId);
      if (!link) return "rejected" as const;
      const session = sessions.get(threadId);
      const release = releaseQuestions(link.t3ThreadId, turnId);
      const steer = threads
        .steer({
          key: `openbot-steer:${turnId}:${messageId}:${text}`,
          threadId: link.t3ThreadId,
          text,
        })
        .pipe(Effect.mapError(channelFailure));
      // Claude needs the correction before its pending question is cancelled.
      let outcome: "accepted" | "rejected" | "uncertain";
      if (session && bots.driverOf(session.instanceId) == "claudeAgent") {
        outcome = yield* steer.pipe(Effect.ensuring(release));
      } else {
        yield* release;
        outcome = yield* steer;
      }
      if (outcome === "accepted") {
        limits.recordContextCharacters(threadId, text.length, session?.key);
      }
      return outcome;
    }),
    steerThread: Effect.fn("DeliveryRunner.steerThread")(
      function* (t3ThreadId, turnId, messageId, text) {
        const link = links.byT3Thread(t3ThreadId);
        const contextKey = link ? link.openbotThreadId : t3ThreadId;
        const session = link ? sessions.get(link.openbotThreadId) : undefined;
        const activeEntry = active.get(t3ThreadId);
        const activeInstanceId =
          session?.instanceId ??
          (activeEntry ? bots.profile(activeEntry.agentId)?.modelSelection?.instanceId : undefined);
        const release = releaseQuestions(t3ThreadId, turnId);
        const steer = threads
          .steer({
            key: `openbot-steer:${turnId}:${messageId}:${text}`,
            threadId: t3ThreadId,
            text,
          })
          .pipe(Effect.mapError(channelFailure));
        // Claude needs the correction before its pending question is cancelled.
        let outcome: "accepted" | "rejected" | "uncertain";
        if (activeInstanceId && bots.driverOf(activeInstanceId) == "claudeAgent") {
          outcome = yield* steer.pipe(Effect.ensuring(release));
        } else {
          yield* release;
          outcome = yield* steer;
        }
        if (outcome === "accepted") {
          limits.recordContextCharacters(contextKey, text.length, session?.key);
        }
        return outcome;
      },
    ),
  });

  channels.bindWorkflowBuilderRunner(
    Effect.fn("DeliveryRunner.workflowBuilderTurn")(function* (input) {
      const bot = bots.profile(input.botId);
      if (!bot) {
        return yield* new OpenBotChannelError({
          reason: "not-found",
          message: `Workflow builder bot "${input.botId}" is not available.`,
        });
      }
      if (input.resetThread) {
        const previous = links.get(input.threadId);
        if (previous) {
          links.retire(input.threadId);
        }
      }
      const existingT3ThreadId = input.resetThread
        ? undefined
        : links.get(input.threadId)?.t3ThreadId;
      const turnPrompt =
        existingT3ThreadId !== undefined
          ? [`<workflow id="${input.workflowId}" />`, `User request: ${input.prompt}`].join("\n\n")
          : input.fullPrompt;
      const keySuffix = yield* Clock.currentTimeMillis;
      const started = yield* threads
        .start({
          key: `openbot-workflow-builder:${input.workflowId}:${input.messages.length}:${keySuffix}`,
          thread: existingT3ThreadId,
          threadKey: input.threadId,
          bot,
          modelSelection: input.modelSelection,
          title: `Workflow builder · ${input.workflowId}`,
          prompt: turnPrompt,
          attachments: input.attachments.map(toChatAttachment),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OpenBotChannelError({
                reason: "failed",
                message: error.reason || "Workflow AI Builder could not start a turn.",
              }),
          ),
        );
      links.put({
        openbotThreadId: input.threadId,
        t3ThreadId: started.threadId,
        agentId: bot.id,
      });
      const onAbort = () => {
        runFork(threads.interrupt(started).pipe(Effect.ignore));
      };
      if (input.signal?.aborted) {
        yield* threads.interrupt(started).pipe(Effect.ignore);
        return yield* Effect.interrupt;
      }
      input.signal?.addEventListener("abort", onAbort, { once: true });
      const waited = yield* threads.wait(started).pipe(
        Effect.onInterrupt(() => threads.interrupt(started).pipe(Effect.ignore)),
        Effect.ensuring(
          Effect.sync(() => {
            input.signal?.removeEventListener("abort", onAbort);
          }),
        ),
        Effect.mapError(
          (error) =>
            new OpenBotChannelError({
              reason: "failed",
              message: error.reason || "Workflow AI Builder turn failed.",
            }),
        ),
      );
      if (waited.status === "failed") {
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: "Workflow AI Builder turn failed.",
        });
      }
      if (waited.status === "interrupted") {
        return yield* Effect.interrupt;
      }
      const answer = waited.messages.findLast(
        (message) =>
          !message.streaming &&
          message.phase !== "commentary" &&
          message.phase !== "partial_answer" &&
          message.text.trim().length > 0,
      );
      return { text: answer?.text ?? "" };
    }),
  );

  if (threads.startCodeScreenAsk) {
    const dispatchCodeScreenAsk = threads.startCodeScreenAsk;
    channels.bindCodeScreenAsk(
      Effect.fn("DeliveryRunner.codeScreenAsk")(function* (input) {
        const botProjectIds = new Set(channels.bots.all().map((bot) => bot.projectId));
        const resolvedAttachments: ChatAttachment[] = [];
        const seenIds = new Set<string>();
        for (const summary of input.attachments ?? []) {
          if (seenIds.has(summary.id)) continue;
          seenIds.add(summary.id);
          resolvedAttachments.push(toChatAttachment(summary));
        }
        for (const draftId of input.attachmentDraftIds) {
          if (seenIds.has(draftId)) continue;
          const file = yield* channels.mailbox
            .resolveAttachment(draftId)
            .pipe(Effect.orElseSucceed(() => null));
          if (!file) continue;
          const summary = channels.mailbox.attachmentsForPaths([file.path])[0];
          if (summary) {
            seenIds.add(summary.id);
            resolvedAttachments.push(toChatAttachment(summary));
          }
        }
        const started = yield* dispatchCodeScreenAsk({
          prompt: input.prompt,
          botProjectIds,
          attachments: resolvedAttachments,
        }).pipe(
          Effect.mapError(
            (error) => new OpenBotChannelError({ reason: "failed", message: error.reason }),
          ),
        );
        return { accepted: true, deliveryId: started.turnId };
      }),
    );
    channels.bindCodeVoice(
      Effect.fn("DeliveryRunner.codeVoice")(function* (input) {
        const botProjectIds = new Set(channels.bots.all().map((bot) => bot.projectId));
        const started = yield* dispatchCodeScreenAsk({
          prompt: input.prompt,
          botProjectIds,
          attachments: [],
        }).pipe(
          Effect.mapError(
            (error) => new OpenBotChannelError({ reason: "failed", message: error.reason }),
          ),
        );
        yield* threads.wait({ threadId: started.threadId, turnId: started.turnId }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              const answer = result.messages.findLast(
                (message) =>
                  !message.streaming &&
                  message.phase !== "commentary" &&
                  message.phase !== "partial_answer" &&
                  message.text.trim().length > 0,
              );
              channels.agentExtras.recordGeminiLiveReply("code", started.turnId, {
                success: result.status === "completed" && answer !== undefined,
                text: answer?.text ?? "The agent did not finish an answer.",
                turnId: started.turnId,
              });
            }),
          ),
          Effect.catch(() =>
            Effect.sync(() => {
              channels.agentExtras.recordGeminiLiveReply("code", started.turnId, {
                success: false,
                text: "The agent did not finish an answer.",
                turnId: started.turnId,
              });
            }),
          ),
          Effect.forkDetach({ startImmediately: true }),
        );
        return started.turnId;
      }),
    );
  }

  return { scan, recover };
});

/** Runs channel deliveries as turns on the bots' threads, picking up where a restart left off. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const channels = yield* OpenBotChannels;
    const runner = yield* makeDeliveryRunner(channels, yield* ChannelThreads, {
      isSafeMode: () => channels.safeMode.isActive(),
    });
    yield* runner.recover();
  }),
);
