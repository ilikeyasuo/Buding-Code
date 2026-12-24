import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OpenBotBotError } from "@t3tools/contracts/openbot";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProjectTrackedFolder } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { McpClientOAuth } from "../mcp/McpClientOAuth.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import {
  ChannelThreadError,
  ChannelThreads,
  type ThreadSession,
  type TurnEnd,
  type TurnMessage,
} from "./ChannelThreads.ts";
import { makeDeliveryRunner } from "./DeliveryRunner.ts";
import { BotProjects, layer as openBotBotsLayer, type ProjectChange } from "./OpenBotBots.ts";
import { OpenBotChannels, layer as openBotChannelsLayer } from "./OpenBotChannels.ts";

export const actor = { id: "local", name: "Me" };

export const designBot = {
  id: "bot-design",
  name: "Dana",
  title: "Designer",
  avatarUrl: null,
  avatarHue: null,
  projectId: "project-dana",
  workspacePath: "",
  backupModels: null,
  taskLimit: null,
  busyMessageMode: null,
} as const;

/** Test settings that tell subscribers about changes, as the real service does. */
/** `initial` is written before any service starts, like settings left by an earlier run. */
const settingsLayer = (initial?: ServerSettingsPatch) =>
  Layer.effect(
    ServerSettingsModule.ServerSettingsService,
    Effect.gen(function* () {
      const base = yield* ServerSettingsModule.ServerSettingsService;
      const changes = yield* PubSub.unbounded<ServerSettings>();
      yield* base.updateSettings({
        projectSettingsOverrides: {
          [ProjectId.make(designBot.projectId)]: {
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-haiku-5-5",
            },
            defaultRuntimeMode: "full-access",
          },
        },
      });
      if (initial) yield* base.updateSettings(initial);
      return ServerSettingsModule.ServerSettingsService.of({
        ...base,
        updateSettings: (patch) =>
          base.updateSettings(patch).pipe(Effect.tap((next) => PubSub.publish(changes, next))),
        streamChanges: Stream.fromPubSub(changes),
        subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
      });
    }),
  ).pipe(Layer.provide(ServerSettingsModule.layerTest()));

/** T3's side of a channel turn: threads and runs that outlive any one runner. */
export const fakeThreads = () => {
  const turns = new Map<
    string,
    {
      threadId: string;
      turnId: string;
      threadKey: string;
      prompt: string;
      attachments: ReadonlyArray<ChatAttachment>;
      modelSelection: ModelSelection | null;
    }
  >();
  const ends = new Map<string, Deferred.Deferred<TurnEnd, ChannelThreadError>>();
  const replies = new Map<string, TurnEnd["messages"]>();
  const started = Deferred.makeUnsafe<{ threadId: string; turnId: string }>();
  const startedTurns = Effect.runSync(
    Queue.unbounded<{
      threadId: string;
      turnId: string;
      prompt: string;
    }>(),
  );
  const released: { threadId: string; turnId: string }[] = [];
  const steered = Deferred.makeUnsafe<{ threadId: string; text: string }>();
  const entered = Deferred.makeUnsafe<void>();
  const gate = Deferred.makeUnsafe<void>();
  Deferred.doneUnsafe(gate, Effect.void);
  let gated = gate;
  let startCalls = 0;
  const compacted: string[] = [];
  const removed: string[] = [];
  const busyThreads = new Set<string>();
  const kept: Array<{ readonly turnId: string; readonly resetAt: string }> = [];
  /** What each thread's provider conversation looks like; a thread not set here never changes. */
  const sessions = new Map<string, ThreadSession>();
  const updates = Effect.runSync(Queue.unbounded<OrchestrationV2TurnItem>());
  const finishedRuns = Effect.runSync(
    Queue.unbounded<{
      readonly id: string;
      readonly status: string;
      readonly threadId: ThreadId;
      readonly userMessageId?: string;
    }>(),
  );
  const service = ChannelThreads.of({
    chatBoundary: () => Effect.succeed(null),
    localAttention: () => Effect.succeed([]),
    routineChats: () =>
      Effect.succeed({ threadId: undefined, prefix: "chat-", available: new Set<string>() }),
    chatTargets: () => Effect.succeed([]),
    chatMessages: () => Effect.succeed(null),
    botChatProject: () => Effect.succeed(null),
    reviewChat: () => Effect.succeed(null),
    resumeLimitedChat: () => Effect.void,
    finishedRuns: Stream.fromQueue(finishedRuns),
    isThreadOpen: (threadId) =>
      Effect.sync(() => threadId.length > 0 && !removed.includes(threadId)),
    updates: Stream.fromQueue(updates),
    releaseQuestions: (turn) =>
      Effect.sync(() => {
        released.push(turn);
      }),
    start: ({ key, thread, threadKey, prompt, attachments, modelSelection }) =>
      Effect.gen(function* () {
        startCalls += 1;
        Deferred.doneUnsafe(entered, Effect.void);
        yield* Deferred.await(gated);
        return yield* Effect.sync(() => {
          const known = turns.get(key);
          if (known) return known;
          const turn = {
            threadId: thread ?? `t3-thread-${turns.size + 1}`,
            turnId: `t3-run-${turns.size + 1}`,
            threadKey,
            prompt,
            attachments,
            modelSelection,
          };
          turns.set(key, turn);
          ends.set(turn.turnId, Deferred.makeUnsafe<TurnEnd, ChannelThreadError>());
          Deferred.doneUnsafe(started, Effect.succeed(turn));
          Queue.offerUnsafe(startedTurns, {
            threadId: turn.threadId,
            turnId: turn.turnId,
            prompt: turn.prompt,
          });
          return turn;
        });
      }),
    wait: ({ turnId }) => Deferred.await(ends.get(turnId)!),
    session: (threadId) =>
      Effect.sync(
        () =>
          sessions.get(threadId) ?? {
            key: `${threadId}|provider-thread|0`,
            instanceId: "claudeAgent",
            contextTokens: null,
          },
      ),
    keepLimitedTurn: ({ turn, resetAt }) =>
      Effect.sync(() => {
        kept.push({ turnId: turn.turnId, resetAt });
      }),
    read: (threadId, turnId) =>
      Effect.sync(() =>
        turnId !== undefined
          ? (replies.get(turnId) ?? [])
          : [...turns.values()]
              .filter((turn) => turn.threadId === threadId)
              .flatMap((turn) => replies.get(turn.turnId) ?? []),
      ),
    interrupt: () => Effect.void,
    busy: (threadId) => Effect.sync(() => busyThreads.has(threadId)),
    compact: ({ threadId }) =>
      Effect.sync(() => {
        compacted.push(threadId);
      }),
    remove: (threadId) =>
      Effect.sync(() => {
        removed.push(threadId);
      }),
    steer: ({ threadId, text }) =>
      Effect.sync(() => {
        Deferred.doneUnsafe(steered, Effect.succeed({ threadId, text }));
        return "accepted" as const;
      }),
  });
  const finish = (turnId: string, text: string) => {
    const messages = [
      {
        id: `${turnId}:reply`,
        turnId,
        text,
        createdAt: "2026-12-10T00:00:00.000Z",
        streaming: false,
      },
    ];
    replies.set(turnId, messages);
    Deferred.doneUnsafe(
      ends.get(turnId)!,
      Effect.succeed({ status: "completed", messages, usageLimit: null }),
    );
  };
  const finishWithMessages = (
    turnId: string,
    messages: ReadonlyArray<TurnMessage>,
    status: TurnEnd["status"] = "completed",
  ) => {
    replies.set(turnId, messages);
    Deferred.doneUnsafe(ends.get(turnId)!, Effect.succeed({ status, messages, usageLimit: null }));
  };
  /** The turn's model reaches its usage limit before it answers. */
  const limit = (turnId: string, resetAt: string | null) => {
    const selection = [...turns.values()].find((turn) => turn.turnId == turnId)?.modelSelection;
    if (!selection) throw new Error("A limit needs a model.");
    return Deferred.doneUnsafe(
      ends.get(turnId)!,
      Effect.succeed({ status: "failed", messages: [], usageLimit: { resetAt, selection } }),
    );
  };
  /** The T3 side loses the turn, e.g. its thread was deleted mid-turn. */
  const lose = (turnId: string, reason: string) =>
    Deferred.doneUnsafe(ends.get(turnId)!, Effect.fail(new ChannelThreadError({ reason })));
  /** Holds every start until the returned effect runs. */
  const holdStarts = () => {
    gated = Deferred.makeUnsafe<void>();
    const held = gated;
    return Effect.sync(() => Deferred.doneUnsafe(held, Effect.void));
  };
  return {
    service,
    turns,
    started,
    startedTurns,
    updates,
    finishedRuns,
    replies,
    steered,
    released,
    entered,
    finish,
    finishWithMessages,
    limit,
    kept,
    sessions,
    lose,
    holdStarts,
    startCalls: () => startCalls,
    compacted,
    removed,
    busyThreads,
  };
};

export const channelsAt = (
  baseDir: string,
  initial?: ServerSettingsPatch,
  providers: ReadonlyArray<ServerProvider> = [],
  generation: Partial<TextGeneration["Service"]> = {},
  mcpOAuth: Partial<McpClientOAuth["Service"]> = {},
) =>
  openBotChannelsLayer.pipe(
    Layer.provide(Layer.mock(TextGeneration)(generation)),
    Layer.provide(
      Layer.mock(McpClientOAuth)({
        accessToken: () => Effect.undefined,
        holdsToken: () => Effect.succeed(false),
        ...mcpOAuth,
      }),
    ),
    Layer.provide(Layer.mock(ProviderInstanceRegistry)({ listInstances: Effect.succeed([]) })),
    Layer.provide(
      Layer.mock(ProviderRegistry)({
        getProviders: Effect.succeed(providers),
        streamChanges: Stream.empty,
      }),
    ),
    Layer.provideMerge(settingsLayer(initial)),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(NodeServices.layer),
  );

/** T3's projects, as far as bots use them. */
export const fakeProjects = (options?: { readonly failCreate?: boolean }) => {
  const created: Array<{ readonly workspaceRoot: string; readonly title: string }> = [];
  const renamed: Array<readonly [string, string]> = [];
  const trackedFolders: Array<readonly [string, ReadonlyArray<ProjectTrackedFolder>]> = [];
  const trackedFoldersUpdates = Effect.runSync(
    Queue.unbounded<readonly [string, ReadonlyArray<ProjectTrackedFolder>]>(),
  );
  const deleted: Array<string> = [];
  const changes = Effect.runSync(Queue.unbounded<ProjectChange>());
  const service = BotProjects.of({
    create: (input) =>
      options?.failCreate
        ? Effect.fail(new OpenBotBotError({ reason: "failed", message: "No projects today." }))
        : Effect.sync(() => {
            created.push(input);
            return ProjectId.make(`project-${created.length}`);
          }),
    rename: (projectId, title) =>
      Effect.sync(() => {
        renamed.push([projectId, title]);
      }),
    setTrackedFolders: (projectId, folders) =>
      Effect.sync(() => {
        trackedFolders.push([projectId, folders]);
      }).pipe(Effect.andThen(Queue.offer(trackedFoldersUpdates, [projectId, folders]))),
    remove: (projectId) =>
      Effect.sync(() => {
        deleted.push(projectId);
      }),
    changes: Stream.fromQueue(changes),
  });
  /** What T3 reports when someone renames or deletes a project outside the bot. */
  const emit = (change: ProjectChange) => Queue.offer(changes, change);
  return { service, created, renamed, trackedFolders, trackedFoldersUpdates, deleted, emit };
};

export const botsAt = (
  baseDir: string,
  projects: ReturnType<typeof fakeProjects>,
  initial?: ServerSettingsPatch,
) =>
  openBotBotsLayer.pipe(
    Layer.provide(Layer.succeed(BotProjects, projects.service)),
    Layer.provide(
      Layer.mock(ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env-local")),
      }),
    ),
    Layer.provideMerge(channelsAt(baseDir, initial)),
  );

export const startRunner = (threads: ReturnType<typeof fakeThreads>) =>
  Effect.gen(function* () {
    const channels = yield* OpenBotChannels;
    const runner = yield* makeDeliveryRunner(channels, threads.service);
    yield* runner.recover();
    return { channels, runner };
  });

/** Creates a channel with the design bot as lead and, unless `quiet`, asks it for work. */
export const openChannel = (channelId = "channel-1", options?: { readonly quiet?: boolean }) =>
  Effect.gen(function* () {
    const { service, bots } = yield* OpenBotChannels;
    bots.upsert(designBot);
    yield* service.command(
      {
        type: "save",
        operationId: `save-${channelId}`,
        channelId,
        draft: {
          name: channelId,
          title: channelId,
          instructions: "",
          members: [{ agentId: designBot.id }],
          leadAgentId: designBot.id,
        },
      },
      actor,
    );
    if (options?.quiet) return;
    yield* service.command(
      {
        type: "send",
        operationId: `send-${channelId}`,
        channelId,
        text: "@Dana draft the settings page",
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
      actor,
    );
  });

/** Listens for channel events from now on; `until` then waits for a condition on them. */
export const listen = (channelId = "channel-1", botId: string = designBot.id) =>
  Effect.gen(function* () {
    const { service, events } = yield* OpenBotChannels;
    const changes = yield* PubSub.subscribe(events);
    const until = (condition: () => boolean) =>
      Effect.gen(function* () {
        while (!condition()) yield* PubSub.take(changes);
      });
    const botReplies = () =>
      service.store.messages(channelId).filter((entry) => entry.author.id === botId);
    const replyLanded = until(
      () =>
        botReplies().length > 0 &&
        service.store.tasks(channelId).every((task) => task.state === "completed"),
    ).pipe(Effect.map(botReplies));
    const turnRunning = until(() =>
      service.store.assignments(channelId).some((assignment) => assignment.state === "running"),
    );
    const taskFailed = until(() =>
      service.store.tasks(channelId).some((task) => task.state === "failed"),
    );
    return { replyLanded, turnRunning, taskFailed, until };
  });
