import { type OpenBotBot, OrchestratorMcpFailure, ProviderInstanceId } from "@t3tools/contracts";
import { type Channel, parseChannelToolArguments } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { OpenBotChannelsApi } from "../../../openbot/OpenBotChannelsApi.ts";
import { OpenBotBots } from "../../../openbot/OpenBotBots.ts";
import { currentBotChannel, OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { createChannel, sendToChannel, showChannel } from "../../../openbot/OpenBotAdmin.ts";
import {
  NoUpdateInput,
  MemoryRecall,
  MemoryMutation,
  OPENBOT_READ_ACTIONS,
  OpenBotAdminToolkit,
  OpenBotBotToolkit,
  OpenBotToolkit,
  ReportFailureInput,
} from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const decodeNoUpdate = Schema.decodeUnknownEffect(NoUpdateInput);
const decodeFailure = Schema.decodeUnknownEffect(ReportFailureInput, { onExcessProperty: "error" });

/**
 * Runs a channel tool as the bot whose channel thread calls it. As in OpenBot, the runtime says
 * who is calling: the channel, bot and turn come from the thread, never from the arguments.
 */
export const callChannelTool = Effect.fn("OpenBotTools.call")(function* (
  channels: OpenBotChannels["Service"],
  threadId: string,
  name: string,
  args: unknown,
) {
  const link = channels.links.byT3Thread(threadId);
  if (link === undefined) return yield* invalid(`${name} works only in a bot's channel thread.`);
  const channelId = channels.service.store.channelForThread(link.openbotThreadId);
  if (channelId === null) return yield* invalid("This thread's channel no longer exists.");
  const running = channels.mailbox
    .unfinished()
    .find(
      (context) =>
        context.channelId == channelId &&
        context.delivery.recipientAgentId == link.agentId &&
        context.delivery.status === "running",
    );
  const turnId = running?.delivery.turnId;
  if (!turnId) return yield* invalid(`${name} works only while a channel task is running here.`);
  if (name == "routine_no_update" || name == "routine_report_failure") {
    const reason =
      name == "routine_report_failure"
        ? yield* decodeFailure(args).pipe(
            Effect.map((input) => input.reason),
            Effect.mapError(() => invalid("Give a reason of 1 to 500 characters.")),
          )
        : yield* decodeNoUpdate(args).pipe(
            Effect.as(undefined),
            Effect.mapError(() => invalid("routine_no_update takes no arguments.")),
          );
    return yield* channels.turns
      .routineOutcome(channels.service, channelId, link.agentId, turnId, reason)
      .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
  }
  const parsed = parseChannelToolArguments(name, args);
  if (!parsed.ok) return yield* invalid(parsed.message);
  const callId = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  return yield* channels.service
    .tool(channelId, link.agentId, turnId, callId, name, parsed.args)
    .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
});

const unavailable = invalid("OpenBot channels are not running on this server.");

export const layer = McpToolAccess.toLayer(
  OpenBotToolkit,
  Object.fromEntries(
    Object.keys(OpenBotToolkit.tools).map((name) => [
      name,
      McpToolAccess.actsAsCaller((args: unknown) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const channels = yield* Effect.serviceOption(OpenBotChannels);
          if (Option.isNone(channels) || scope.thread === undefined) return yield* unavailable;
          return yield* callChannelTool(channels.value, scope.thread.threadId, name, args).pipe(
            Effect.provide(SecureRandom.layerWebCrypto),
          );
        }),
      ),
    ]),
  ) as McpToolAccess.Handlers<typeof OpenBotToolkit.tools>,
);

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);

const isRead = (action: string): action is (typeof OPENBOT_READ_ACTIONS)[number] =>
  (OPENBOT_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const openbotChannels = Effect.serviceOption(OpenBotChannels).pipe(
  Effect.flatMap(Effect.fromOption),
  Effect.mapError(() => unavailable),
);

const openbotBots = Effect.serviceOption(OpenBotBots).pipe(
  Effect.flatMap(Effect.fromOption),
  Effect.mapError(() => unavailable),
);

const botView = (bot: OpenBotBot) => ({
  id: bot.id,
  name: bot.name,
  title: bot.title,
  projectId: bot.projectId,
  workspacePath: bot.workspacePath,
  providerInstanceId: bot.modelSelection?.instanceId ?? "",
  model: bot.modelSelection?.model ?? "",
  permission: bot.runtimeMode,
});

const knownChannel = (channels: OpenBotChannels["Service"], channelId: string) =>
  channels.service.store.exists(channelId)
    ? Effect.succeed(channelId)
    : Effect.fail(invalid(`No channel ${channelId}.`));

export const adminLayer = McpToolAccess.toLayer(OpenBotAdminToolkit, {
  t3_openbot: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const channels = yield* openbotChannels;
        {
          if (input.action === "bots") {
            const listed = (yield* openbotBots).list();
            return {
              bots: listed.bots.map(botView),
              removed: listed.removed.map((bot) => ({ id: bot.id, name: bot.name })),
            };
          }
          if (input.action === "channels") {
            const { store } = channels.service;
            return { channels: store.ids().map((id) => ({ id, name: store.get(id).name })) };
          }
          const channelId = yield* knownChannel(
            channels,
            yield* required(input.channelId, "channelId"),
          );
          return { view: showChannel(channels, channelId) };
        }
      }),
    ),
    McpToolAccess.writesOwnerWork("change OpenBot bots and channels", (input) =>
      Effect.gen(function* () {
        const channels = yield* openbotChannels;
        {
          if (input.action === "bot_add") {
            if ((input.provider === undefined) != (input.model === undefined))
              return yield* invalid("`provider` and `model` go together.");
            const bot = yield* (yield* openbotBots)
              .create({
                name: yield* required(input.name, "name"),
                title: input.title,
                ...(input.provider === undefined || input.model === undefined
                  ? {}
                  : {
                      modelSelection: {
                        instanceId: ProviderInstanceId.make(input.provider),
                        model: input.model,
                      },
                    }),
                runtimeMode: input.permission,
              })
              .pipe(Effect.mapError((failure) => invalid(failure.message)));
            return { bot: botView(bot) };
          }
          if (input.action === "bot_remove") {
            const bots = yield* openbotBots;
            yield* bots
              .remove(yield* required(input.botId, "botId"))
              .pipe(Effect.mapError((failure) => invalid(failure.message)));
            return { bots: bots.list().bots.map(botView) };
          }
          if (input.action === "bot_restore") {
            const bot = yield* (yield* openbotBots)
              .restore(yield* required(input.botId, "botId"))
              .pipe(Effect.mapError((failure) => invalid(failure.message)));
            return { bot: botView(bot) };
          }
          if (input.action === "channel_create") {
            const channel = yield* createChannel(channels, {
              name: yield* required(input.name, "name"),
              memberIds: yield* required(input.members, "members"),
              leadId: yield* required(input.lead, "lead"),
            }).pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
            return { channel: { id: channel.id, name: channel.name } };
          }
          const channelId = yield* knownChannel(
            channels,
            yield* required(input.channelId, "channelId"),
          );
          yield* sendToChannel(channels, channelId, yield* required(input.text, "text")).pipe(
            Effect.mapError((failure) => invalid(stated(failure.cause))),
          );
          return { view: showChannel(channels, channelId) };
        }
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
    ),
  ),
});

const requireBotScope = Effect.fn("OpenBotTools.requireBotScope")(function* (dmOnly: boolean) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const channels = yield* openbotChannels;
  if (scope.thread === undefined || !scope.openbotBotId) {
    return yield* invalid("This tool works only inside an OpenBot bot thread.");
  }
  if (dmOnly && scope.openbotChannel === true) {
    return yield* invalid(
      "This tool is for direct bot chats; inside a channel task, use channel_assign or channel_transfer.",
    );
  }
  if (!channels.bots.has(scope.openbotBotId)) {
    return yield* invalid(`Bot ${scope.openbotBotId} is not registered.`);
  }
  return {
    channels,
    botId: scope.openbotBotId,
    threadId: scope.thread.threadId,
    inChannel: scope.openbotChannel === true,
  };
});

const botChannelInfo = (channels: OpenBotChannels["Service"], channel: Channel) => ({
  id: channel.id,
  name: channel.name,
  title: channel.title,
  leadAgentId: channel.leadAgentId,
  members: channel.members.map((member) => ({
    id: member.agentId,
    name: channels.bots.get(member.agentId)?.name ?? member.agentId,
  })),
  instructions: channel.instructions.slice(0, 300),
});

const decodeRecall = Schema.decodeUnknownEffect(Schema.fromJsonString(MemoryRecall));
const decodeMutation = Schema.decodeUnknownEffect(Schema.fromJsonString(MemoryMutation));
const decodeError = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

const memoryTool = Effect.fn("OpenBotTools.memory")(function* (tool: string, input: unknown) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { channels, botId, threadId, inChannel } = yield* requireBotScope(false);
  const runId = scope.openbotRunId;
  if (!runId) return yield* invalid("Memory tools require an active bot turn.");
  if (inChannel) {
    const link = channels.links.byT3Thread(threadId);
    if (!link || link.agentId != botId || !currentBotChannel(channels, link))
      return yield* invalid("This channel is no longer available.");
  }
  const callId = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const result = channels.botMemories.actions.handleTool(
    {
      tool,
      arguments: input,
      namespace: null,
      callId,
      threadId,
      turnId: runId,
    },
    botId,
  );
  const text = result?.contentItems[0]?.text;
  if (!text) return yield* invalid("The memory tool did not return a result.");
  if (!result.success) {
    const failure = yield* decodeError(text).pipe(
      Effect.mapError((error) => invalid(stated(error))),
    );
    return yield* invalid(failure.error);
  }
  return text;
}, Effect.provide(SecureRandom.layerWebCrypto));

const changeMemory = Effect.fn("OpenBotTools.changeMemory")((tool: string, input: unknown) =>
  memoryTool(tool, input).pipe(
    Effect.flatMap(decodeMutation),
    Effect.mapError((error) => invalid(stated(error))),
  ),
);
const recallMemory = Effect.fn("OpenBotTools.recallMemory")((tool: string, input: unknown) =>
  memoryTool(tool, input).pipe(
    Effect.flatMap(decodeRecall),
    Effect.mapError((error) => invalid(stated(error))),
  ),
);

const markMessage = Effect.fn("OpenBotTools.markMessage")(function* (
  input: Parameters<OpenBotChannelsApi["Service"]["agentMark"]>[2],
) {
  const { botId, threadId } = yield* requireBotScope(true);
  const { openbotRunId } = yield* McpInvocationContext.McpInvocationContext;
  if (!openbotRunId) return yield* invalid("Message tools require an active bot turn.");
  const api = yield* Effect.serviceOption(OpenBotChannelsApi);
  if (Option.isNone(api)) return yield* unavailable;
  return yield* api.value
    .agentMark({ botId, threadId }, openbotRunId, input)
    .pipe(Effect.mapError((error) => invalid(error.message)));
});

const skillTool = Effect.fn("OpenBotTools.skill")(function* (name: string, input: unknown) {
  const { channels, botId, threadId, inChannel } = yield* requireBotScope(false);
  if (inChannel) {
    const link = channels.links.byT3Thread(threadId);
    if (!link || link.agentId != botId || !currentBotChannel(channels, link))
      return yield* invalid("This channel is no longer available.");
  }
  return yield* channels.skills
    .tool(botId, name, input)
    .pipe(Effect.mapError((error) => invalid(error.message)));
});

export const botLayer = McpToolAccess.toLayer(OpenBotBotToolkit, {
  create_skill: McpToolAccess.actsAsCaller((input) => skillTool("create_skill", input)),
  revise_skill: McpToolAccess.actsAsCaller((input) => skillTool("revise_skill", input)),
  list_local_skills: McpToolAccess.readsAsCaller((input) => skillTool("list_local_skills", input)),
  read_local_skill: McpToolAccess.readsAsCaller((input) => skillTool("read_local_skill", input)),
  install_local_skill: McpToolAccess.actsAsCaller((input) =>
    skillTool("install_local_skill", input),
  ),
  set_skill_enabled: McpToolAccess.actsAsCaller((input) => skillTool("set_skill_enabled", input)),
  uninstall_skill: McpToolAccess.actsAsCaller((input) => skillTool("uninstall_skill", input)),
  openbot_pin_message: McpToolAccess.actsAsCaller((input) => markMessage(input)),
  openbot_react_to_user_message: McpToolAccess.actsAsCaller((input) => markMessage(input)),
  openbot_list_agents: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* requireBotScope(true);
      return {
        agents: channels.bots
          .all()
          .filter(
            (bot) =>
              bot.id != botId && (!query || bot.name.toLowerCase().includes(query.toLowerCase())),
          )
          .map(({ id, name, title }) => ({ id, name, title })),
      };
    }),
  ),
  openbot_send_message: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId, threadId } = yield* requireBotScope(true);
      return yield* channels
        .sendMessage(botId, threadId, input)
        .pipe(Effect.mapError((error) => invalid(stated(error))));
    }),
  ),
  openbot_list_channels: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* requireBotScope(true);
      const list = channels.service.store
        .ids()
        .map((id) => channels.service.store.get(id))
        .filter((channel) => input.includeArchived === true || !channel.archived)
        .map((channel) => botChannelInfo(channels, channel));
      return { channels: list };
    }),
  ),
  openbot_send_to_channel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId, threadId } = yield* requireBotScope(true);
      const channelId = yield* knownChannel(channels, input.channelId);
      const channel = channels.service.store.get(channelId);
      if (channel.archived) {
        return yield* invalid(`Channel ${channel.name} is archived.`);
      }
      const operationId = yield* (yield* SecureRandom.SecureRandom).uuidV4();
      yield* channels.service
        .handoff({
          operationId,
          channelId,
          senderAgentId: botId,
          senderTaskId: threadId,
          text: input.text,
          recipientAgentIds: [...(input.recipientAgentIds ?? [])],
          sourcePaths: [...(input.paths ?? [])],
        })
        .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
      return { channelId, channelName: channel.name };
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ),
  openbot_create_channel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* requireBotScope(true);
      const random = yield* SecureRandom.SecureRandom;
      const channelId = `channel-${yield* random.uuidV4()}`;
      const operationId = yield* random.uuidV4();
      const actor = { id: botId, name: channels.bots.get(botId)?.name ?? botId };
      const channel = yield* channels.service
        .command(
          {
            type: "save",
            operationId,
            channelId,
            draft: {
              name: input.name,
              title: input.title ?? "",
              instructions: input.instructions ?? "",
              members: input.memberAgentIds.map((agentId) => ({ agentId })),
              leadAgentId: input.leadAgentId ?? input.memberAgentIds[0] ?? null,
            },
          },
          actor,
        )
        .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
      return { channel: botChannelInfo(channels, channel) };
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ),
  openbot_update_channel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* requireBotScope(true);
      const channelId = yield* knownChannel(channels, input.channelId);
      const existing = channels.service.store.get(channelId);
      const random = yield* SecureRandom.SecureRandom;
      const actor = { id: botId, name: channels.bots.get(botId)?.name ?? botId };
      if (input.archive === true) {
        const archived = yield* channels.service
          .command({ type: "archive", operationId: yield* random.uuidV4(), channelId }, actor)
          .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
        return { channel: botChannelInfo(channels, archived) };
      }
      const members =
        input.memberAgentIds !== undefined
          ? input.memberAgentIds.map((agentId) => ({ agentId }))
          : existing.members.map((member) => ({ agentId: member.agentId }));
      const updated = yield* channels.service
        .command(
          {
            type: "save",
            operationId: yield* random.uuidV4(),
            channelId,
            draft: {
              name: input.name ?? existing.name,
              title: input.title ?? existing.title,
              instructions: input.instructions ?? existing.instructions,
              members,
              leadAgentId:
                input.leadAgentId !== undefined ? input.leadAgentId : existing.leadAgentId,
              ...(existing.isolated === undefined ? {} : { isolated: existing.isolated }),
              ...(existing.browser === undefined ? {} : { browser: existing.browser }),
              ...(existing.icon === undefined ? {} : { icon: existing.icon }),
            },
          },
          actor,
        )
        .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
      return { channel: botChannelInfo(channels, updated) };
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ),
  openbot_remember: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId, threadId, inChannel } = yield* requireBotScope(false);
      const link = channels.links.byT3Thread(threadId);
      if (inChannel && !link) return yield* invalid("This channel is no longer available.");
      if (link) {
        const channel = currentBotChannel(channels, link);
        if (!channel || link.agentId != botId)
          return yield* invalid("This channel is no longer available.");
        if (channel.isolated) {
          if (input.memoryId !== undefined)
            return yield* invalid(
              "This channel is isolated, so a memory from it cannot change your own memories. Save the corrected fact without memoryId: it becomes a channel memory.",
            );
          const result = yield* callChannelTool(channels, threadId, "channel_remember", {
            text: input.text,
          }).pipe(Effect.provide(SecureRandom.layerWebCrypto));
          if (
            typeof result != "object" ||
            result == null ||
            !("accepted" in result) ||
            !result.accepted
          ) {
            return yield* invalid(
              result && typeof result == "object" && "reason" in result
                ? String(result.reason)
                : "The channel could not save this memory.",
            );
          }
          return {
            status: "saved",
            savedAs: "channel memory",
            note: "This channel is isolated: the members of this channel see the memory here, and your other chats do not.",
          } as const;
        }
      }
      return yield* changeMemory("remember", input);
    }),
  ),
  openbot_forget_memory: McpToolAccess.actsAsCaller((input) =>
    changeMemory("forget_memory", input),
  ),
  openbot_set_memory_inclusion: McpToolAccess.actsAsCaller((input) =>
    changeMemory("set_memory_inclusion", input),
  ),
  openbot_search_memories: McpToolAccess.readsAsCaller((input) =>
    recallMemory("search_memories", input),
  ),
  openbot_list_memories: McpToolAccess.readsAsCaller((input) =>
    recallMemory("list_memories", input),
  ),
});
