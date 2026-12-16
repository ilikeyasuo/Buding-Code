import {
  type OpenBotBot,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  RunId,
} from "@t3tools/contracts";
import {
  type Channel,
  parseChannelToolArguments,
  dashboardToolSchema,
  runDashboardTool,
  handleDataTool,
  handleCrmTool,
  handleRoutineFlowTool,
  handleWorkflowTool,
  handleWorkflowAnswerTool,
  PasswordVaultError,
  redactSecrets,
  type VaultAgentChange,
  WORKFLOW_CHANGE_TOOL_NAMES,
  quietRoutineRun,
  agentWebhookRoutineWriter,
  webhookToolTrigger,
  webhookRoutineToolResult,
  routineToolSchedule,
  routineToolSchema,
  type OpenBotToolResponse,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as PubSub from "effect/PubSub";

import { OpenBotChannelsApi } from "../../../openbot/OpenBotChannelsApi.ts";
import { OpenBotBots } from "../../../openbot/OpenBotBots.ts";
import { currentBotChannel, OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { assertFullAccess, loadCaller } from "../../threadAccess.ts";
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

const routineOutcomeReason = (name: string, args: unknown) =>
  name == "routine_report_failure"
    ? decodeFailure(args).pipe(
        Effect.map((input) => input.reason),
        Effect.mapError(() => invalid("Give a reason of 1 to 500 characters.")),
      )
    : decodeNoUpdate(args).pipe(
        Effect.as(undefined),
        Effect.mapError(() => invalid("routine_no_update takes no arguments.")),
      );

export const callBotRoutineOutcome = Effect.fn("OpenBotTools.routineOutcome")(function* (
  channels: OpenBotChannels["Service"],
  botId: string,
  threadId: string,
  turnId: string,
  name: string,
  args: unknown,
) {
  const reason = yield* routineOutcomeReason(name, args);
  const delivery = channels.mailbox
    .findDeliveriesByTurn(botId, turnId)
    .find((entry) => entry.taskId == threadId && entry.delivery.status == "running")?.delivery;
  if (!delivery || delivery.sender.kind != "routine" || !channels.bots.get(botId))
    return yield* invalid("Use this tool only in a routine run.");
  const run = channels.agentRoutines.run(delivery.sender.runId);
  if (!run || run.status == "cancelled") return yield* invalid("This routine no longer runs.");
  const quiet = quietRoutineRun(run);
  if (run.agentId == botId && (quiet || reason != null)) {
    const resumed = yield* Effect.result(
      Effect.try({
        try: () => channels.agentRoutines.resumeAfterPause(botId, run.routineId, run.scheduledFor),
        catch: (cause) => invalid(stated(cause)),
      }),
    );
    if (resumed._tag == "Failure" || resumed.success) {
      if (reason == null)
        return yield* invalid(
          resumed._tag == "Failure"
            ? "You paused this routine, and it stays paused. Give a short report that says that the routine is paused, and that the user can turn it on again."
            : "Nothing to report is not a stop condition, so this routine is on again. If the requested stop condition was met, pause it again and report why. Otherwise call this tool again.",
        );
      const outcome = channels.turns.recordOutcome(turnId, quiet, reason);
      return {
        ...outcome,
        note:
          resumed._tag == "Failure"
            ? "This run failed. The routine could not be turned on again. Tell the user it stays paused."
            : "This run failed. The routine is on again because failure is not a stop condition. Give your answer as usual.",
      };
    }
  }
  return channels.turns.recordOutcome(turnId, quiet, reason);
});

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
    const reason = yield* routineOutcomeReason(name, args);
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
          if (
            !scope.openbotChannel &&
            (name == "routine_no_update" || name == "routine_report_failure")
          ) {
            if (!scope.openbotBotId || !scope.openbotRunId)
              return yield* invalid("Use this tool only in a routine run.");
            return yield* callBotRoutineOutcome(
              channels.value,
              scope.openbotBotId,
              scope.thread.threadId,
              scope.openbotRunId,
              name,
              args,
            );
          }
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

const currentBot = Effect.fn("OpenBotTools.currentBot")(function* () {
  const { channels, botId, threadId, inChannel } = yield* requireBotScope(false);
  if (inChannel) {
    const link = channels.links.byT3Thread(threadId);
    if (!link || link.agentId != botId || !currentBotChannel(channels, link))
      return yield* invalid("This channel is no longer available.");
  }
  if (!channels.bots.get(botId)) return yield* invalid("This bot was removed.");
  return { channels, botId };
});

const decodeToolResult = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const readToolResult = Effect.fn("OpenBotTools.result")(function* (result: OpenBotToolResponse) {
  const text = result.contentItems[0]?.text;
  if (!text) return yield* invalid("The OpenBot tool did not return a result.");
  if (!result.success) {
    const failure = yield* decodeError(text).pipe(
      Effect.mapError((error) => invalid(stated(error))),
    );
    return yield* invalid(failure.error);
  }
  return yield* decodeToolResult(text).pipe(Effect.mapError((error) => invalid(stated(error))));
});

const routineRequest = Effect.fn("OpenBotTools.routineRequest")(function* (
  channels: OpenBotChannels["Service"],
  botId: string,
) {
  const context = yield* loadCaller();
  yield* assertNotLinked(context, "manage webhook routines");
  const { caller, scope, threads } = context;
  const turn = scope.openbotRunId;
  const denied = invalid(
    "Only a person's message in a direct bot chat or a thread they opened can change webhook routines.",
  );
  if (
    !caller ||
    scope.openbotChannel ||
    !turn ||
    caller.activeRunId != turn ||
    caller.projectId != channels.bots.get(botId)?.projectId ||
    caller.id.startsWith("inbox-")
  )
    return yield* denied;
  const deliveries = channels.mailbox.findDeliveriesByTurn(botId, turn);
  if (deliveries.length) {
    if (
      deliveries.some(
        ({ delivery, taskId }) => delivery.sender.kind != "user" || taskId != caller.id,
      )
    )
      return yield* denied;
  }
  // Direct T3 user messages are stored in the thread, outside OpenBot's mailbox.
  const { messages } = yield* threads
    .getThreadRecords(caller.id, ["messages"], { messageRunIds: [RunId.make(turn)] })
    .pipe(Effect.mapError((error) => invalid(stated(error))));
  const request = messages.findLast(
    (m) => m.runId == turn && m.role == "user" && m.createdBy == "user" && !m.streaming,
  );
  if (!request && !deliveries.length) return yield* denied;
  return request ? { threadId: caller.id, messageId: request.id } : null;
});

const routineTool = Effect.fn("OpenBotTools.routine")(function* (name: string, input: unknown) {
  const { channels, botId } = yield* currentBot();
  const parsed = routineToolSchema.safeParse({ name, input });
  if (!parsed.success) return yield* invalid(parsed.error.message);
  const command = parsed.data;
  const agentId = command.input.agentId ?? botId;
  if (!channels.bots.get(agentId)) return yield* invalid("Unknown routine agent.");
  const store = channels.agentRoutines;
  const { openbotRunId } = yield* McpInvocationContext.McpInvocationContext;
  const current =
    "routineId" in command.input && command.input.routineId
      ? store.getRecord(agentId, command.input.routineId)
      : null;
  const recordCard = (
    request: Effect.Success<ReturnType<typeof routineRequest>>,
    routineId: string,
  ) => {
    if (!request || agentId != botId) return Effect.succeed(false);
    // The mutation is committed. A missing chat marker must not make the model retry it.
    return Effect.try({
      try: () =>
        store.recordCard(botId, request.threadId, {
          messageId: request.messageId,
          routineId,
          action: current ? "updated" : "created",
        }),
      catch: stated,
    }).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not record routine card", error).pipe(Effect.as(false)),
      ),
    );
  };
  if (
    command.name == "create_webhook_routine" ||
    command.name == "update_webhook_routine" ||
    (command.name == "delete_routine" && current?.trigger.kind == "webhook")
  ) {
    if (!channels.webhooks.enabled)
      return yield* invalid("Webhook tasks are disabled by host policy.");
    const request = yield* routineRequest(channels, botId);
    const events = yield* channels.webhooks.open.pipe(
      Effect.mapError(() => invalid("The signing key store is unavailable.")),
    );
    const writer = agentWebhookRoutineWriter(events);
    if (command.name == "delete_routine") {
      const { routineId } = command.input;
      yield* writer
        .delete({ agentId, routineId })
        .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
      yield* events.syncRoutes({ all: false });
      return { deleted: true, agentId, routineId };
    }
    if (command.name == "update_webhook_routine" && current?.trigger.kind != "webhook")
      return yield* invalid("No webhook routine has this routineId.");
    const fields = command.input;
    const name = fields.name === undefined ? current?.name : fields.name.trim();
    const instruction =
      fields.instruction === undefined ? current?.instruction : fields.instruction.trim();
    if (!name || !instruction)
      return yield* invalid("A routine name and instruction are required.");
    if (
      store
        .listRecords(agentId)
        .some(
          (routine) =>
            routine.id != current?.id && routine.name.trim().toLowerCase() == name.toLowerCase(),
        )
    )
      return yield* invalid("A routine with this name already exists.");
    const trigger = yield* Effect.try({
      try: () =>
        webhookToolTrigger(
          fields,
          current?.trigger.kind == "webhook" ? current.trigger : undefined,
        ),
      catch: (cause) => invalid(stated(cause)),
    });
    const routine = yield* writer
      .save({
        ...(current ? { routineId: current.id } : {}),
        agentId,
        name,
        instruction,
        active: fields.active === undefined ? (current?.active ?? true) : fields.active,
        timezone: current ? current.timezone : channels.routines.timezone(),
        ...trigger,
        ...(fields.limitPolicy ? { limitPolicy: fields.limitPolicy } : {}),
        ...(fields.runIn ? { runIn: fields.runIn } : {}),
      })
      .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
    const recorded = yield* recordCard(request, routine.id);
    return webhookRoutineToolResult(routine, recorded, current != null);
  }
  if (current?.trigger.kind == "webhook" && command.name == "test_routine")
    return yield* invalid("Only the user can test a webhook in routine settings.");
  if (current?.trigger.kind == "webhook" && command.name == "update_routine")
    return yield* invalid("Use update_webhook_routine to edit this routine.");
  if (command.name == "test_routine")
    return yield* store
      .test(agentId, command.input.routineId)
      .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  if ("checkScript" in command.input && command.input.checkScript !== undefined) {
    if (agentId != botId)
      return yield* invalid("Only a bot's own routines may use its check scripts.");
    if (command.input.checkScript) {
      const caller = yield* loadCaller();
      yield* assertNotLinked(caller, "configure a routine check script");
      yield* assertFullAccess(caller, "Routine check scripts require full access.");
      if (!store.canCheck(botId))
        return yield* invalid("This bot cannot run routine check scripts.");
    }
  }
  const request =
    agentId == botId &&
    openbotRunId &&
    (command.name == "create_routine" || command.name == "update_routine")
      ? Option.getOrNull(yield* routineRequest(channels, botId).pipe(Effect.option))
      : null;
  const result = yield* Effect.try({
    try: () => {
      if (command.name == "list_routines") return store.describe(agentId, command.input.routineId);
      if (command.name == "delete_routine") {
        const { routineId } = command.input;
        if (!store.get(agentId, routineId)) throw new Error("No such routine for this bot.");
        store.delete(agentId, routineId);
        return { deleted: true, agentId, routineId };
      }
      const { name, instruction, schedule, active, limitPolicy, missedPolicy, runIn, checkScript } =
        command.input;
      const options = {
        ...(limitPolicy ? { limitPolicy } : {}),
        ...(missedPolicy ? { missedPolicy } : {}),
        ...(runIn ? { runIn } : {}),
      };
      if (command.name == "create_routine") {
        const create = command.input;
        const key = create.name.trim().toLowerCase();
        const existing = store
          .listRecords(agentId)
          .find((row) => row.name.trim().toLowerCase() == key);
        if (existing)
          throw new Error(
            `Routine "${existing.name}" already exists with routineId ${existing.id}. Call update_routine to change it instead of creating another.`,
          );
        return store.create({
          agentId,
          name: create.name,
          instruction: create.instruction,
          schedule: routineToolSchedule(create.schedule),
          active: create.active ?? true,
          timezone: create.timezone ?? channels.routines.timezone(),
          ...options,
          ...(create.checkScript ? { checkScript: create.checkScript } : {}),
        });
      }
      const fields = {
        ...options,
        ...(name == null ? {} : { name }),
        ...(instruction == null ? {} : { instruction }),
        ...(active == null ? {} : { active }),
        ...(schedule ? { schedule: routineToolSchedule(schedule) } : {}),
        ...(checkScript === undefined
          ? {}
          : { checkScript: checkScript == "" ? null : checkScript }),
      };
      if (!Object.keys(fields).length) throw new Error("At least one routine update is required.");
      return store.updateFromTool(
        { agentId, routineId: command.input.routineId, ...fields },
        botId,
        openbotRunId,
        openbotRunId != null && channels.turns.hasRoutineOutcome(openbotRunId),
      );
    },
    catch: (cause) => invalid(stated(cause)),
  });
  if ("id" in result) yield* recordCard(request, result.id);
  if (command.name != "list_routines")
    yield* PubSub.publish(channels.events, { type: "botRoutines", botId: agentId });
  return result;
});

const waitTool = Effect.fn("OpenBotTools.wait")(function* (
  tool: "await_event" | "list_waits" | "close_wait",
  input: unknown,
) {
  const { channels, botId } = yield* currentBot();
  const { caller, scope, threads } = yield* loadCaller();
  const turnId = scope.openbotRunId;
  if (
    !caller ||
    !turnId ||
    caller.activeRunId != turnId ||
    caller.projectId != channels.bots.get(botId)?.projectId
  )
    return yield* invalid("Wait tools require the bot's active turn.");
  const threadId = caller.id;
  const inExecutionThread = scope.openbotChannel == true || threadId.startsWith("inbox-");
  const handle = () =>
    channels.agentRoutines.waits.handleTool(
      {
        tool,
        threadId,
        turnId,
        callId: scope.requestNamespace,
        namespace: "openbot",
        arguments: input,
      },
      { agentId: botId, inExecutionThread },
    );
  const active = channels.mailbox.findDeliveriesByTurn(botId, turnId);
  if (active.some((context) => context.taskId != threadId))
    return yield* invalid("The active delivery belongs to another conversation.");
  const request =
    tool == "await_event" && !inExecutionThread && active.length == 0
      ? (yield* threads
          .getThreadRecords(threadId, ["messages"], { messageRunIds: [RunId.make(turnId)] })
          .pipe(Effect.mapError((error) => invalid(stated(error))))).messages.findLast(
          (message) =>
            message.role == "user" &&
            message.createdBy == "user" &&
            message.runId == turnId &&
            !message.streaming,
        )
      : undefined;
  const result = yield* Effect.try({
    try: () =>
      request
        ? channels.mailbox.withChatRequest(
            {
              taskId: threadId,
              managedAttachments: [],
              delivery: {
                id: `t3-wait-request:${request.id}`,
                messageId: request.id,
                turnId,
                recipientAgentId: botId,
                sender: { kind: "user" },
                text: request.text,
                attachments: [],
                replyToMessageId: null,
                createdAt: DateTime.formatIso(request.createdAt),
                status: "completed",
                position: null,
                error: null,
              },
            },
            handle,
          )
        : handle(),
    catch: (cause) => invalid(stated(cause)),
  });
  if (!result) return yield* invalid("Unknown OpenBot wait tool.");
  return yield* readToolResult(result);
});

const workflowTool = Effect.fn("OpenBotTools.workflows")(function* (name: string, input: unknown) {
  const { channels, botId } = yield* currentBot();
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { runtime } = channels.workflows;
  if (name == "workflow_answer") {
    const turnId = scope.openbotRunId;
    if (!turnId || !scope.thread) return yield* invalid("Answer from the active workflow step.");
    const ids = channels.mailbox
      .findDeliveriesByTurn(botId, turnId)
      .filter(
        ({ taskId, delivery }) => taskId == scope.thread?.threadId && delivery.status == "running",
      )
      .map(({ delivery }) => delivery.id);
    const answer = yield* handleWorkflowAnswerTool(input, runtime, ids).pipe(
      Effect.mapError((error) => invalid(stated(error.cause))),
    );
    return yield* readToolResult(answer);
  }
  if (WORKFLOW_CHANGE_TOOL_NAMES.has(name)) {
    const caller = yield* loadCaller();
    yield* assertNotLinked(caller, "run or change a workflow");
    yield* assertFullAccess(caller, "Running or changing workflows requires full access.");
  }
  const callKey = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const result = yield* handleWorkflowTool(
    name,
    input,
    runtime,
    botId,
    callKey,
    new Set(channels.bots.all().map((bot) => bot.id)),
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    (title) =>
      McpClientInput.askApproval({
        key: "delete-workflow",
        state: JSON.stringify([scope.requestNamespace, input, title]),
        message: `Delete the workflow “${title}” together with all runs and saved versions?`,
      }).pipe(Effect.map((answer) => answer == "accepted")),
  ).pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  if (!result) return yield* invalid("Unknown OpenBot workflow tool.");
  return yield* readToolResult(result);
}, Effect.provide(SecureRandom.layerWebCrypto));

const routineFlowTool = Effect.fn("OpenBotTools.routineFlows")(function* (
  name: string,
  input: unknown,
) {
  const { channels, botId } = yield* currentBot();
  const result = yield* handleRoutineFlowTool(
    name,
    input,
    botId,
    channels.flows.runtime,
    new Set(channels.bots.all().map((bot) => bot.id)),
  ).pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  if (!result) return yield* invalid("Unknown OpenBot routine flow tool.");
  return yield* readToolResult(result);
});

const dataTool = Effect.fn("OpenBotTools.data")(function* (name: string, input: unknown) {
  const { channels, botId } = yield* currentBot();
  const result = yield* handleDataTool(name, input, botId, channels.tables).pipe(
    Effect.mapError((error) => invalid(stated(error.cause))),
  );
  if (!result) return yield* invalid("Unknown OpenBot data tool.");
  if (result.success && (name == "execute_data" || name == "delete_table"))
    yield* PubSub.publish(channels.events, { type: "sharedTables" });
  return yield* readToolResult(result);
});

const dashboardTool = Effect.fn("OpenBotTools.dashboard")(function* (input: unknown) {
  const { channels, botId } = yield* currentBot();
  const parsed = dashboardToolSchema.safeParse(input);
  if (!parsed.success) return yield* invalid(parsed.error.message);
  if (parsed.data.refresh) {
    const caller = yield* loadCaller();
    yield* assertNotLinked(caller, "schedule a dashboard refresh");
    yield* assertFullAccess(caller, "Dashboard refresh commands require full access.");
    if (!channels.dashboard.canRefresh(botId))
      return yield* invalid(
        "Dashboard refresh commands require a full-access bot with a workspace and no folder restrictions.",
      );
  }
  const id = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const result = yield* runDashboardTool(
    channels.dashboard.service.forAgents(),
    botId,
    parsed.data,
    () => id,
  ).pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  return yield* readToolResult(result);
}, Effect.provide(SecureRandom.layerWebCrypto));

const skillTool = Effect.fn("OpenBotTools.skill")(function* (name: string, input: unknown) {
  const { channels, botId } = yield* currentBot();
  return yield* channels.skills
    .tool(botId, name, input)
    .pipe(Effect.mapError((error) => invalid(error.message)));
});

const crmTool = Effect.fn("OpenBotTools.crm")(function* (name: string, input: unknown) {
  const { channels, botId, threadId } = yield* requireBotScope(false);
  if (!channels.bots.get(botId)) return yield* invalid("This bot was removed.");
  const result = yield* handleCrmTool(
    name,
    input,
    channels.crm.handle,
    botId,
    threadId,
    redactSecrets,
  ).pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  if (!result) return yield* invalid(`Unknown CRM tool: ${name}`);
  return yield* readToolResult(result);
});

const isPasswordVaultError = Schema.is(PasswordVaultError);

const vaultFailure = (error: unknown) =>
  invalid(isPasswordVaultError(error) ? stated(error.cause) : stated(error));

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const vaultSaveChange = (input: Record<string, unknown>): VaultAgentChange => {
  const kind = input.kind;
  const str = (key: string) => (typeof input[key] === "string" ? input[key] : undefined);
  const num = (key: string) => (typeof input[key] === "number" ? input[key] : undefined);
  if (kind === "contact") {
    return {
      kind: "contact",
      ...(typeof input.id === "string" ? { id: input.id } : {}),
      fields: {
        label: str("label"),
        fullName: str("fullName"),
        address: str("address"),
        address2: str("address2"),
        city: str("city"),
        region: str("region"),
        postalCode: str("postalCode"),
        country: str("country"),
        phone: str("phone"),
        email: str("email"),
      },
    };
  }
  if (kind === "login") {
    return {
      kind: "login",
      id: typeof input.id === "string" ? input.id : "",
      username: str("username"),
      password: str("password"),
      twoStepKey: str("twoStepKey"),
    };
  }
  return {
    kind: "card",
    id: typeof input.id === "string" ? input.id : "",
    label: str("label"),
    nameOnCard: str("nameOnCard"),
    expMonth: num("expMonth"),
    expYear: num("expYear"),
    billingContactId:
      input.billingContactId === null
        ? null
        : typeof input.billingContactId === "string"
          ? input.billingContactId
          : undefined,
  };
};

export const botLayer = McpToolAccess.toLayer(OpenBotBotToolkit, {
  list_routines: McpToolAccess.readsAsCaller((input) => routineTool("list_routines", input)),
  list_api_keys: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      const keys = yield* channels.webhooks.keys
        .list(botId)
        .pipe(Effect.mapError(() => invalid("Could not list the saved keys.")));
      return { keys };
    }),
  ),
  save_api_key: McpToolAccess.actsAsCaller((rawInput) =>
    Effect.gen(function* () {
      const input = asRecord(rawInput);
      const { channels, botId } = yield* currentBot();
      const bot = channels.bots.get(botId);
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const key = typeof input.key === "string" ? input.key.trim() : "";
      const notes = typeof input.notes === "string" ? input.notes : undefined;
      if (!name || !key) return yield* invalid("API key name and value are required.");
      const saved = yield* channels.vault.items
        .saveApiKey({ name, key, notes }, { id: botId, name: bot?.name }, false)
        .pipe(Effect.mapError(vaultFailure));
      yield* channels.webhooks.keys.remove(botId, name).pipe(Effect.ignore);
      yield* channels.webhooks.keys.syncVault().pipe(Effect.ignore);
      const listed = yield* channels.webhooks.keys
        .list(botId)
        .pipe(Effect.mapError(() => invalid("Could not read saved API key path.")));
      const match = listed.find((entry) => entry.name === name);
      return {
        status: saved.created ? "added" : "updated",
        name,
        path: match?.path ?? "",
      };
    }),
  ),
  remove_api_key: McpToolAccess.actsAsCaller((rawInput) =>
    Effect.gen(function* () {
      const input = asRecord(rawInput);
      const { channels, botId } = yield* currentBot();
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name) return yield* invalid("API key name is required.");
      const removed = yield* channels.webhooks.keys
        .remove(botId, name)
        .pipe(Effect.mapError(() => invalid("Could not remove the saved key.")));
      const removedVault = yield* channels.vault.items
        .removeAgentApiKey(botId, name)
        .pipe(Effect.mapError(vaultFailure));
      yield* channels.webhooks.keys.syncVault().pipe(Effect.ignore);
      return { removed: removed || removedVault, name };
    }),
  ),
  list_vault_items: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      if (!channels.vault.items.ready()) {
        return yield* invalid("The Vault is currently unavailable.");
      }
      return channels.vault.items.listForAgent(botId);
    }),
  ),
  save_vault_item: McpToolAccess.actsAsCaller((rawInput) =>
    Effect.gen(function* () {
      const input = asRecord(rawInput);
      const { channels, botId } = yield* currentBot();
      const bot = channels.bots.get(botId);
      if (input.kind === "login" && typeof input.id !== "string") {
        const website = typeof input.website === "string" ? input.website : "";
        const username = typeof input.username === "string" ? input.username : "";
        const password = typeof input.password === "string" ? input.password : "";
        const saved = yield* channels.vault.items
          .saveLogin({ origin: website, username, password }, { id: botId, name: bot?.name })
          .pipe(Effect.mapError(vaultFailure));
        return {
          status: saved.created ? "added" : saved.changed ? "updated" : "unchanged",
          id: saved.id,
          kind: saved.kind,
          name: saved.name,
        };
      }
      const saved = yield* channels.vault.items
        .save(vaultSaveChange(input), { id: botId, name: bot?.name })
        .pipe(Effect.mapError(vaultFailure));
      return {
        status: saved.created ? "added" : "updated",
        id: saved.id,
        kind: saved.kind,
        name: saved.name,
      };
    }),
  ),
  delete_vault_item: McpToolAccess.actsAsCaller((rawInput) =>
    Effect.gen(function* () {
      const input = asRecord(rawInput);
      const { channels, botId } = yield* currentBot();
      const id = typeof input.id === "string" ? input.id : "";
      if (!id) return yield* invalid("Vault item id is required.");
      const deleted = yield* channels.vault.items
        .delete(id, botId)
        .pipe(Effect.mapError(vaultFailure));
      if (!deleted) return yield* invalid("Vault item not found.");
      return { deleted: true, ...deleted };
    }),
  ),
  crm_find: McpToolAccess.readsAsCaller((input) => crmTool("crm_find", input)),
  crm_customer: McpToolAccess.readsAsCaller((input) => crmTool("crm_customer", input)),
  crm_payments: McpToolAccess.readsAsCaller((input) => crmTool("crm_payments", input)),
  crm_propose: McpToolAccess.actsAsCaller((input) => crmTool("crm_propose", input)),
  create_webhook_routine: McpToolAccess.actsAsCaller((input) =>
    routineTool("create_webhook_routine", input),
  ),
  update_webhook_routine: McpToolAccess.actsAsCaller((input) =>
    routineTool("update_webhook_routine", input),
  ),
  create_routine: McpToolAccess.actsAsCaller((input) => routineTool("create_routine", input)),
  update_routine: McpToolAccess.actsAsCaller((input) => routineTool("update_routine", input)),
  test_routine: McpToolAccess.actsAsCaller((input) => routineTool("test_routine", input)),
  delete_routine: McpToolAccess.actsAsCaller((input) => routineTool("delete_routine", input)),
  await_event: McpToolAccess.actsAsCaller((input) => waitTool("await_event", input)),
  list_waits: McpToolAccess.readsAsCaller((input) => waitTool("list_waits", input)),
  close_wait: McpToolAccess.actsAsCaller((input) => waitTool("close_wait", input)),
  list_workflows: McpToolAccess.readsAsCaller((input) => workflowTool("list_workflows", input)),
  read_workflow: McpToolAccess.readsAsCaller((input) => workflowTool("read_workflow", input)),
  read_workflow_runs: McpToolAccess.readsAsCaller((input) =>
    workflowTool("read_workflow_runs", input),
  ),
  edit_workflow: McpToolAccess.actsAsCaller((input) => workflowTool("edit_workflow", input)),
  delete_workflow: McpToolAccess.actsAsCaller((input) => workflowTool("delete_workflow", input)),
  run_workflow: McpToolAccess.actsAsCaller((input) => workflowTool("run_workflow", input)),
  workflow_answer: McpToolAccess.actsAsCaller((input) => workflowTool("workflow_answer", input)),
  list_routine_flows: McpToolAccess.readsAsCaller((input) =>
    routineFlowTool("list_routine_flows", input),
  ),
  connect_routine_agents: McpToolAccess.actsAsCaller((input) =>
    routineFlowTool("connect_routine_agents", input),
  ),
  disconnect_routine_agents: McpToolAccess.actsAsCaller((input) =>
    routineFlowTool("disconnect_routine_agents", input),
  ),
  list_tables: McpToolAccess.readsAsCaller((input) => dataTool("list_tables", input)),
  query_data: McpToolAccess.readsAsCaller((input) => dataTool("query_data", input)),
  execute_data: McpToolAccess.actsAsCaller((input) => dataTool("execute_data", input)),
  delete_table: McpToolAccess.actsAsCaller((input) => dataTool("delete_table", input)),
  dashboard: McpToolAccess.actsAsCaller(dashboardTool),
  create_skill: McpToolAccess.actsAsCaller((input) => skillTool("create_skill", input)),
  revise_skill: McpToolAccess.actsAsCaller((input) => skillTool("revise_skill", input)),
  list_local_skills: McpToolAccess.readsAsCaller((input) => skillTool("list_local_skills", input)),
  read_local_skill: McpToolAccess.readsAsCaller((input) => skillTool("read_local_skill", input)),
  install_local_skill: McpToolAccess.actsAsCaller((input) =>
    skillTool("install_local_skill", input),
  ),
  set_skill_enabled: McpToolAccess.actsAsCaller((input) => skillTool("set_skill_enabled", input)),
  uninstall_skill: McpToolAccess.actsAsCaller((input) => skillTool("uninstall_skill", input)),
  openbot_list_external_connections: McpToolAccess.readsAsCaller(({ platform }) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      const connections = channels.messaging
        .snapshot()
        .connections.filter((conn) => !platform || conn.platform === platform)
        .map(({ id, platform: kind, name, enabled, accountLabel, defaultChatId }) => ({
          id,
          platform: kind,
          name,
          enabled,
          accountLabel,
          defaultChatId,
        }));
      return { connections };
    }),
  ),
  openbot_send_external_message: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      const sent = yield* channels.messaging.post(
        input.connectionId,
        input.placeId ?? "",
        input.text,
      );
      if ("failure" in sent) {
        return yield* invalid(`Could not send external message (${sent.failure}).`);
      }
      return { posted: true };
    }),
  ),
  openbot_email_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      const snap = yield* channels.email
        .snapshot()
        .pipe(Effect.mapError((error) => invalid(error.message)));
      if (!snap.enabled) return yield* invalid("Email Center is disabled.");
      const accountId =
        input.accountId ?? snap.overview.defaultAccountId ?? snap.overview.accounts[0]?.id;
      if (!accountId) return yield* invalid("No email accounts connected.");
      const folderPath =
        input.folderPath ??
        snap.overview.folders.find((f) => f.accountId === accountId && f.role === "inbox")?.path ??
        "INBOX";
      return yield* channels.email
        .action({
          _tag: "list",
          accountId,
          folderPath,
          ...(input.query !== undefined ? { query: input.query } : {}),
          ...(input.flag !== undefined ? { flag: input.flag } : {}),
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_email_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      return yield* channels.email
        .action({ _tag: "thread", accountId: input.accountId, refs: input.refs })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_email_send: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      const snap = yield* channels.email
        .snapshot()
        .pipe(Effect.mapError((error) => invalid(error.message)));
      if (!snap.enabled) return yield* invalid("Email Center is disabled.");
      const account =
        snap.overview.accounts.find((a) => a.id === input.accountId) ??
        snap.overview.accounts.find((a) => a.id === snap.overview.defaultAccountId) ??
        snap.overview.accounts[0];
      if (!account) return yield* invalid("No email accounts connected.");
      if (input.draftOnly) {
        return yield* channels.email
          .action({
            _tag: "saveDraft",
            accountId: account.id,
            from: account.address,
            to: input.to,
            cc: input.cc ?? [],
            subject: input.subject,
            text: input.text,
            replyTo: null,
            replaces: null,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      return yield* channels.email
        .action({
          _tag: "send",
          accountId: account.id,
          from: account.address,
          to: input.to,
          cc: input.cc ?? [],
          subject: input.subject,
          text: input.text,
          replyTo: null,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  vault_lookup_login: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      if (input.loginId) {
        const password = yield* channels.vault.logins
          .secretFor(input.loginId, input.origin, "password", botId)
          .pipe(Effect.mapError(vaultFailure));
        if (!password) return yield* invalid("Login not found or not shared with this bot.");
        return { id: input.loginId, password };
      }
      const logins = yield* channels.vault.logins
        .loginsFor(input.origin, botId)
        .pipe(Effect.mapError(vaultFailure));
      return { logins: logins ?? [] };
    }),
  ),
  vault_two_step_code: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      const code = yield* channels.vault.logins
        .secretFor(input.loginId, input.origin, "totp", botId)
        .pipe(Effect.mapError(vaultFailure));
      return { code };
    }),
  ),
  openbot_screen_capture: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      const shot = yield* channels.computerUse
        .captureScreen()
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { path: shot.path, mimeType: shot.mimeType };
    }),
  ),
  openbot_desktop_windows: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      return yield* channels.computerUse
        .listWindows()
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_desktop_action: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      if (input.kind === "activateApp") {
        if (!input.app) return yield* invalid("app is required for activateApp.");
        return yield* channels.computerUse
          .control({ kind: "activateApp", app: input.app })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      if (input.kind === "typeText") {
        if (!input.text) return yield* invalid("text is required for typeText.");
        return yield* channels.computerUse
          .control({ kind: "typeText", text: input.text })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      if (!input.key) return yield* invalid("key is required for keystroke.");
      return yield* channels.computerUse
        .control({
          kind: "keystroke",
          key: input.key,
          ...(input.modifiers ? { modifiers: input.modifiers } : {}),
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_pin_message: McpToolAccess.actsAsCaller((input) => markMessage(input)),
  openbot_react_to_user_message: McpToolAccess.actsAsCaller((input) => markMessage(input)),
  openbot_list_agents: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* requireBotScope(true);
      const waits = channels.agentRoutines.waits.countByAgent();
      return {
        agents: channels.bots
          .all()
          .filter(
            (bot) =>
              bot.id != botId && (!query || bot.name.toLowerCase().includes(query.toLowerCase())),
          )
          .map(({ id, name, title }) => ({
            id,
            name,
            title,
            ...(waits.has(id) ? { openWaits: waits.get(id) } : {}),
          })),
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
