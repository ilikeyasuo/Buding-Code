import { type OpenBotBot, OrchestratorMcpFailure, ProviderInstanceId } from "@t3tools/contracts";
import { parseChannelToolArguments } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { OpenBotBots } from "../../../openbot/OpenBotBots.ts";
import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { createChannel, sendToChannel, showChannel } from "../../../openbot/OpenBotAdmin.ts";
import { OPENBOT_READ_ACTIONS, OpenBotAdminToolkit, OpenBotToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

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
