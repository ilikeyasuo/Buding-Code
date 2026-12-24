import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { McpServerName, type McpServerConfig } from "@t3tools/contracts/agentTools";
import { CommandId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  BrowserProfile,
  BrowserProfileId,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
} from "@t3tools/contracts/browserProfile";
import { isOpenBotWorkThreadId, type OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_BOT_FOLDER_LIMIT,
  OPENBOT_LOCAL_MEMBER_ID,
} from "@t3tools/contracts/openbotChannels";
import type { OpenBotClientComputerCommand } from "@t3tools/contracts/openbotClientComputer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ATTACHMENT_LIMITS,
  type Channel,
  CHANNEL_FOLDER_LIMIT,
  channelFolderCoverage,
  folderInside,
  parseChannelToolArguments,
  dashboardToolSchema,
  runDashboardTool,
  handleDataTool,
  handleCrmTool,
  handleRoutineFlowTool,
  handleWorkflowTool,
  handleWorkflowAnswerTool,
  localSkillTools,
  runLocalSkillTool,
  PasswordVaultError,
  redactSecrets,
  type VaultAgentChange,
  websiteMatchesOrigin,
  WORKFLOW_CHANGE_TOOL_NAMES,
  quietRoutineRun,
  agentWebhookRoutineWriter,
  webhookToolTrigger,
  webhookRoutineToolResult,
  routineToolSchedule,
  routineToolSchema,
} from "@t3tools/openbot-vendor";
import { CustomWidgetInputFailed } from "@t3tools/openbot-vendor/widgets";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as PubSub from "effect/PubSub";

import * as ServerConfig from "../../../config.ts";
import { ChannelViewer } from "../../../openbot/AgentAccessStore.ts";
import type { ApiReferenceClient } from "../../../openbot/BotAgentExtras.ts";
import type { EmailToolContext } from "../../../openbot/BotEmail.ts";
import {
  clampRunTimeoutMs,
  resolveClientComputerDevice,
} from "../../../openbot/BotClientComputer.ts";
import type { DiscordPostChange } from "../../../openbot/BotMessaging.ts";
import { OpenBotChannelsApi } from "../../../openbot/OpenBotChannelsApi.ts";
import { OpenBotBots } from "../../../openbot/OpenBotBots.ts";
import { currentBotChannel, OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import * as ServerBrowserPage from "../../../preview/ServerBrowserPage.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { assertFullAccess, loadCaller } from "../../threadAccess.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { createChannel, sendToChannel, showChannel } from "../../../openbot/OpenBotAdmin.ts";
import { openBotExtraHandlers } from "./extraTools.ts";
import { openBotWave2Handlers } from "./wave2Tools.ts";
import { openBotV92Handlers } from "./v92Tools.ts";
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

const decodeFeedbackJsonEffect = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeFeedbackJsonEffect = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

// Dynamic MCP tools encode results with Schema.toCodecJson(Schema.Unknown), which rejects
// objects carrying explicit `undefined` property values (such as ChannelService.tool's
// boundedHistoryPage for channel_history). Strip undefined keys before returning.
const stripUndefinedJson = (value: unknown): unknown => {
  if (value === undefined) return null;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => stripUndefinedJson(item));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      out[key] = stripUndefinedJson(entry);
    }
  }
  return out;
};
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
  const raw = yield* channels.service
    .tool(channelId, link.agentId, turnId, callId, name, parsed.args)
    .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
  return stripUndefinedJson(raw);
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
            }).pipe(
              Effect.mapError((failure) =>
                invalid("cause" in failure ? stated(failure.cause) : failure.message),
              ),
            );
            return { channel: { id: channel.id, name: channel.name } };
          }
          const channelId = yield* knownChannel(
            channels,
            yield* required(input.channelId, "channelId"),
          );
          yield* sendToChannel(channels, channelId, yield* required(input.text, "text")).pipe(
            Effect.mapError((failure) =>
              invalid("cause" in failure ? stated(failure.cause) : failure.message),
            ),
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
  ...(channel.isolated !== undefined ? { isolated: channel.isolated } : {}),
  ...(channel.folders && channel.folders.length > 0 ? { folders: [...channel.folders] } : {}),
});

const resolveGrantableFolders = Effect.fn("OpenBotTools.resolveGrantableFolders")(function* (
  channels: OpenBotChannels["Service"],
  input: {
    readonly existing: ReadonlyArray<string>;
    readonly requested: ReadonlyArray<string>;
    readonly memberIds: ReadonlyArray<string>;
    readonly limit: number;
    readonly workspacePath?: string | undefined;
  },
) {
  let kept = [...input.existing];
  const granted: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const workspace =
    input.workspacePath && input.workspacePath.length > 0
      ? yield* channels.folders.directory(input.workspacePath)
      : null;
  const shared = channels.folders.sharedRoot;
  for (const rawPath of input.requested) {
    const resolved = yield* channels.folders.directory(rawPath);
    if (resolved === null) {
      skipped.push({ path: rawPath, reason: "Directory not found." });
      continue;
    }
    const covered =
      (workspace !== null && folderInside(workspace, resolved)) ||
      (input.workspacePath !== undefined && folderInside(shared, resolved)) ||
      channelFolderCoverage(resolved, kept) !== null;
    if (covered) {
      granted.push(resolved);
      continue;
    }
    if (yield* channels.folders.protected(resolved, input.memberIds)) {
      skipped.push({ path: rawPath, reason: "Protected directory cannot be granted." });
      continue;
    }
    const next = kept.filter((entry) => !folderInside(resolved, entry));
    if (next.length >= input.limit) {
      skipped.push({ path: rawPath, reason: `Folder limit (${input.limit}) reached.` });
      continue;
    }
    kept = [...next, resolved];
    granted.push(resolved);
  }
  return { folders: kept, granted, skipped };
});

const decodeRecall = Schema.decodeUnknownEffect(Schema.fromJsonString(MemoryRecall));
const decodeMutation = Schema.decodeUnknownEffect(Schema.fromJsonString(MemoryMutation));
const decodeError = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);
const encodeJsonValue = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const memoryTool = Effect.fn("OpenBotTools.memory")(function* (tool: string, input: unknown) {
  const caller = yield* currentThreadCaller();
  const { channels, scope, callerId, threadId, inChannel } = caller;
  const runId = caller.isBot ? scope.openbotRunId : caller.turnId;
  if (!runId) return yield* invalid("Memory tools require an active bot turn.");
  let channelLink: ReturnType<typeof channels.links.byT3Thread> | undefined;
  if (inChannel) {
    channelLink = channels.links.byT3Thread(threadId);
    if (
      !channelLink ||
      channelLink.agentId != callerId ||
      !currentBotChannel(channels, channelLink)
    )
      return yield* invalid("This channel is no longer available.");
  }
  const callId = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  if (tool === "remember" && channelLink) {
    const channelId = channels.service.store.channelForThread(channelLink.openbotThreadId);
    if (
      channelId !== null &&
      channels.service.store.exists(channelId) &&
      channels.service.store.get(channelId).isolated
    ) {
      const args =
        typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
      if (args.memoryId !== undefined) {
        return yield* invalid(
          "This channel is isolated, so a memory from it cannot change your own memories. Save the corrected fact without memoryId: it becomes a channel memory.",
        );
      }
      const savedChannelMemory = yield* channels.service
        .tool(channelId, callerId, runId, callId, "channel_remember", { text: args.text })
        .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
      return encodeJsonValue(
        typeof savedChannelMemory === "object" &&
          savedChannelMemory !== null &&
          "accepted" in savedChannelMemory &&
          savedChannelMemory.accepted === true
          ? {
              status: "saved",
              savedAs: "channel memory",
              note: "This channel is isolated: the members of this channel see the memory here, and your other chats do not.",
            }
          : { status: "saved", savedAs: "channel memory" },
      );
    }
  }
  if (!channels.isAgentMemoryEnabled(callerId)) {
    return yield* invalid(
      "OpenBot memory is off for you, so this tool does not work. Use a connected memory app instead, or tell the user that they can turn on OpenBot memory in your settings.",
    );
  }
  const externalMemory = channels.agentExternalMemory(callerId);
  if (externalMemory) {
    const externalOutcome = yield* channels.callExternalMemoryTool({
      tool,
      arguments: input,
      agentId: callerId,
      source: externalMemory,
    });
    if (!externalOutcome.ok) return yield* invalid(externalOutcome.text);
    if (
      tool === "search_memories" &&
      externalOutcome.payload &&
      typeof externalOutcome.payload === "object"
    ) {
      const payload = externalOutcome.payload as { source?: string; results?: string };
      return encodeJsonValue({
        memories: [],
        hasMore: false,
        ...(payload.source ? { source: payload.source } : {}),
        ...(payload.results !== undefined ? { results: payload.results } : {}),
      });
    }
    return externalOutcome.text;
  }
  const result = channels.botMemories.actions.handleTool(
    {
      tool,
      arguments: input,
      namespace: null,
      callId,
      threadId,
      turnId: runId,
    },
    callerId,
    redactSecrets,
    channels.isTurnActive(runId),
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
const recallMemory = Effect.fn("OpenBotTools.recallMemory")(function* (
  tool: string,
  input: unknown,
) {
  const { channels } = yield* currentThreadCaller();
  const recalled = yield* memoryTool(tool, input).pipe(
    Effect.flatMap(decodeRecall),
    Effect.mapError((error) => invalid(stated(error))),
  );
  if (channels.adminPolicies.policies().browsingMemoryEnabled) return recalled;
  return {
    ...recalled,
    memories: recalled.memories.filter((entry) => !entry.site),
  };
});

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

const CODE_CALLER_ID = "code";
const CODE_CALLER_NAME = "Code";

const resolveWorkspaceAgentId = (scope: McpInvocationContext.McpInvocationScope): string =>
  scope.openbotBotId ?? CODE_CALLER_ID;

const SHARED_LIBRARY_OWNER_IDS = new Set(["shared", "attachments", "workflows", "workflow"]);

const isRequestedByPerson = (
  channels: OpenBotChannels["Service"],
  scope: McpInvocationContext.McpInvocationScope,
  callerId: string,
  turnId: string | undefined,
): boolean => {
  if (scope.openbotChannel === true) return false;
  if (scope.thread && isOpenBotWorkThreadId(scope.thread.threadId)) {
    const threadId = scope.thread.threadId;
    const task = channels.agentTasks.getByThreadId(threadId) ?? channels.agentTasks.get(threadId);
    const link = channels.links.byT3Thread(threadId);
    const inChannel =
      link !== undefined && channels.service.store.channelForThread(link.openbotThreadId) !== null;
    const inExternalThread =
      channels.messaging.getInboundRoute(`thread:${threadId}`) !== null ||
      channels.externalImBridge.findActiveRun(callerId, threadId) !== null;
    const isPersonTaskThread =
      task !== null &&
      task.agentId === callerId &&
      task.origin === "user" &&
      !inChannel &&
      !inExternalThread;
    if (!isPersonTaskThread) return false;
  }
  if (scope.client?.linked === true) return false;
  if (!turnId) return true;
  const deliveries = channels.mailbox.findDeliveriesByTurn(callerId, turnId);
  if (deliveries.length === 0) return true;
  return deliveries.every(
    ({ delivery }) =>
      delivery.sender.kind === "user" &&
      channels.messaging.getInboundRoute(`delivery:${delivery.id}`) === null &&
      channels.mailbox.senderMember(delivery.messageId) === undefined,
  );
};

const requireRequestedByPerson = (
  channels: OpenBotChannels["Service"],
  scope: McpInvocationContext.McpInvocationScope,
  callerId: string,
  turnId: string | undefined,
  actionDescription: string,
) =>
  isRequestedByPerson(channels, scope, callerId, turnId)
    ? Effect.void
    : Effect.fail(
        invalid(
          `Only a person's direct message in your OpenBot chat can ${actionDescription}. Ask the user directly instead of retrying in this turn.`,
        ),
      );

const requireOwnerApproval = Effect.fn("OpenBotTools.requireOwnerApproval")(function* (
  channels: OpenBotChannels["Service"],
  caller: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly callerId: string;
    readonly callerName: string;
    readonly threadId: ThreadId;
    readonly turnId?: string | undefined;
  },
  request: {
    readonly actionDescription: string;
    readonly title: string;
    readonly message: string;
    readonly danger?: boolean;
    readonly approveLabel?: string;
  },
) {
  yield* requireRequestedByPerson(
    channels,
    caller.scope,
    caller.callerId,
    caller.turnId,
    request.actionDescription,
  );
  const decision = yield* channels.askUi
    .requestInput({
      kind: "ask_ui",
      agentId: caller.callerId,
      agentName: caller.callerName,
      threadId: caller.threadId,
      title: request.title,
      message: request.message,
      ...(request.danger !== undefined ? { danger: request.danger } : {}),
      actions: [
        {
          id: "approve",
          label: request.approveLabel ?? (request.danger ? "Confirm" : "Approve"),
          style: request.danger ? "danger" : "primary",
        },
        { id: "deny", label: "Deny", style: "secondary" },
      ],
    })
    .pipe(Effect.mapError((error) => invalid(error.message)));
  if (decision.status !== "answered" || decision.actionId !== "approve") {
    return yield* invalid(
      decision.status === "answered"
        ? `Owner declined approval to ${request.actionDescription}.`
        : `Owner approval to ${request.actionDescription} was cancelled or timed out.`,
    );
  }
});

const currentBot = Effect.fn("OpenBotTools.currentBot")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { channels, botId, threadId, inChannel } = yield* requireBotScope(false);
  if (inChannel) {
    const link = channels.links.byT3Thread(threadId);
    if (!link || link.agentId != botId || !currentBotChannel(channels, link))
      return yield* invalid("This channel is no longer available.");
  }
  const bot = channels.bots.get(botId);
  if (!bot) return yield* invalid("This bot was removed.");
  return {
    channels,
    botId,
    scope,
    threadId,
    turnId: scope.openbotRunId,
    callerId: bot.id,
    callerName: bot.name,
    inChannel,
  };
});

const currentThreadCaller = Effect.fn("OpenBotTools.currentThreadCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const channels = yield* openbotChannels;
  if (scope.thread === undefined) {
    return yield* invalid("This tool works only inside an active thread.");
  }
  const threadId = scope.thread.threadId;
  if (scope.openbotBotId) {
    const bot = channels.bots.get(scope.openbotBotId);
    if (!bot) {
      return yield* invalid(
        channels.bots.has(scope.openbotBotId)
          ? "This bot was removed."
          : `Bot ${scope.openbotBotId} is not registered.`,
      );
    }
    if (scope.openbotChannel === true) {
      const link = channels.links.byT3Thread(threadId);
      if (!link || link.agentId !== bot.id || !currentBotChannel(channels, link)) {
        return yield* invalid("This channel is no longer available.");
      }
    }
    return {
      channels,
      scope,
      callerId: bot.id,
      callerName: bot.name,
      threadId,
      turnId: scope.openbotRunId ?? scope.requestNamespace,
      workspacePath: bot.workspacePath,
      isBot: true as const,
      inChannel: scope.openbotChannel === true,
    };
  }
  const configOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const callerOpt = yield* loadCaller().pipe(Effect.option);
  const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  let workspacePath = Option.isSome(configOpt) ? configOpt.value.cwd : process.cwd();
  const threadShell = Option.isSome(callerOpt) ? callerOpt.value.caller : undefined;
  if (threadShell?.worktreePath) {
    workspacePath = threadShell.worktreePath;
  } else if (threadShell?.projectId !== undefined && Option.isSome(projectStoreOpt)) {
    const project = yield* projectStoreOpt.value
      .get(threadShell.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(project) && project.value.workspaceRoot) {
      workspacePath = project.value.workspaceRoot;
    }
  }
  return {
    channels,
    scope,
    callerId: resolveWorkspaceAgentId(scope),
    callerName: CODE_CALLER_NAME,
    threadId,
    turnId: threadShell?.activeRunId ?? scope.openbotRunId ?? scope.requestNamespace,
    workspacePath,
    isBot: false as const,
    inChannel: false as const,
  };
});

type ThreadCallerContext = Effect.Success<ReturnType<typeof currentThreadCaller>>;

const isRoutineTurn = (caller: ThreadCallerContext): boolean =>
  caller.isBot &&
  caller.channels.mailbox
    .findDeliveriesByTurn(caller.callerId, caller.turnId)
    .some(({ delivery }) => delivery.sender.kind === "routine");

const emailToolContext = (caller: ThreadCallerContext): EmailToolContext => ({
  workspacePath: () => caller.workspacePath,
  redact: redactSecrets,
  agentId: caller.callerId,
  turnId: caller.turnId,
  requestedByAdministrator: () => {
    if (caller.inChannel || caller.scope.client?.linked === true) return false;
    if (caller.isBot) {
      const deliveries = caller.channels.mailbox.findDeliveriesByTurn(
        caller.callerId,
        caller.turnId,
      );
      if (deliveries.some(({ delivery }) => delivery.sender.kind !== "user")) return false;
    }
    return true;
  },
});

type OpenBotToolResponseLike = {
  readonly success: boolean;
  readonly contentItems: ReadonlyArray<
    | { readonly type: "inputText"; readonly text: string }
    | { readonly type: "inputImage"; readonly imageUrl: string }
  >;
};

const decodeToolResult = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const readToolResult = Effect.fn("OpenBotTools.result")(function* (
  result: OpenBotToolResponseLike,
) {
  const textItem = result.contentItems.find(
    (item): item is { readonly type: "inputText"; readonly text: string } =>
      item.type === "inputText",
  );
  const text = textItem?.text;
  if (!text) return yield* invalid("The OpenBot tool did not return a result.");
  if (!result.success) {
    const failure = yield* decodeError(text).pipe(Effect.option);
    return yield* invalid(Option.isSome(failure) ? failure.value.error : text);
  }
  const decoded = yield* decodeToolResult(text).pipe(Effect.option);
  return Option.isSome(decoded) ? decoded.value : { text };
});

const isExternalChatCaller = (caller: ThreadCallerContext): boolean => {
  if (caller.channels.externalImBridge.findActiveRun(caller.callerId, caller.threadId) !== null) {
    return true;
  }
  if (!caller.isBot) return false;
  return caller.channels.mailbox
    .findDeliveriesByTurn(caller.callerId, caller.turnId)
    .some(
      ({ delivery }) =>
        caller.channels.externalImBridge.statusMessageIdFor(`delivery:${delivery.id}`) !== null ||
        caller.channels.messaging.getInboundRoute(`delivery:${delivery.id}`) !== null ||
        delivery.id.startsWith("messaging:"),
    );
};

const EMAIL_EXTERNAL_CHAT_REFUSAL =
  "Email tools are not available in an external chat. Ask the user in OpenBot.";

const emailTool = Effect.fn("OpenBotTools.emailTool")(function* (name: string, input: unknown) {
  const caller = yield* currentThreadCaller();
  if (isExternalChatCaller(caller)) {
    return yield* invalid(EMAIL_EXTERNAL_CHAT_REFUSAL);
  }
  const context = emailToolContext(caller);
  const result = yield* caller.channels.email.emailTools.handle(name, input, context);
  return yield* readToolResult(result);
});

const emailSendTool = Effect.fn("OpenBotTools.emailSend")(function* (input: unknown) {
  const caller = yield* currentThreadCaller();
  if (isExternalChatCaller(caller)) {
    return yield* invalid(EMAIL_EXTERNAL_CHAT_REFUSAL);
  }
  const context = emailToolContext(caller);
  const tools = caller.channels.email.emailTools;
  const plan = yield* tools.planSend(input, context);
  if (plan.kind === "result") {
    return yield* readToolResult(plan.response);
  }
  const autoSend = yield* tools.sendsWithoutAsking(caller.callerId);
  const letterRecord = plan.letter as {
    readonly bcc?: ReadonlyArray<string>;
    readonly html?: string | null;
  };
  const confirmation = yield* caller.channels.email
    .requestSendConfirmation({
      agentId: caller.callerId,
      accountId: plan.letter.accountId,
      to: plan.letter.to,
      cc: plan.letter.cc,
      bcc: Array.isArray(letterRecord.bcc) ? [...letterRecord.bcc] : [],
      subject: plan.letter.subject,
      body: plan.letter.text,
      html: typeof letterRecord.html === "string" ? letterRecord.html : null,
      replyTo: plan.letter.replyTo ?? null,
      threadId: caller.threadId,
      mode: autoSend ? "auto" : "ask",
    })
    .pipe(Effect.mapError((error) => invalid(error.message)));
  if (confirmation.decision === "cancel") {
    return { sent: false, cancelled: true };
  }
  const updatedLetter = {
    ...plan.letter,
    subject: confirmation.subject,
    text: confirmation.body,
  };
  const sent =
    confirmation.automatic === true
      ? yield* tools
          .sendWithoutAsking(caller.callerId, updatedLetter)
          .pipe(Effect.mapError((error) => invalid(stated(error.cause))))
      : confirmation.decision === "always_send"
        ? yield* tools
            .sendAndStopAsking(caller.callerId, updatedLetter)
            .pipe(Effect.mapError((error) => invalid(stated(error.cause))))
        : yield* tools
            .send(updatedLetter)
            .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  return { sent: true, ...sent };
});

const isExternalImTurn = (caller: ThreadCallerContext): boolean => {
  if (!caller.isBot) return false;
  const deliveries = caller.channels.mailbox.findDeliveriesByTurn(caller.callerId, caller.turnId);
  return deliveries.some(
    ({ delivery }) =>
      caller.channels.externalImBridge.statusMessageIdFor(`delivery:${delivery.id}`) !== null ||
      caller.channels.messaging.getInboundRoute(`delivery:${delivery.id}`) !== null ||
      delivery.id.startsWith("messaging:"),
  );
};

const isDelegatedAgentTurn = (caller: ThreadCallerContext): boolean =>
  caller.isBot &&
  caller.channels.mailbox
    .findDeliveriesByTurn(caller.callerId, caller.turnId)
    .some(({ delivery }) => delivery.sender.kind === "agent");

const dashboardPageTool = Effect.fn("OpenBotTools.dashboardPage")(function* (input: unknown) {
  const caller = yield* currentThreadCaller();
  if (caller.inChannel || caller.scope.client?.linked === true || isExternalImTurn(caller)) {
    return yield* invalid("Dashboard pages are private to OpenBot. Ask in a direct OpenBot chat.");
  }
  const mayPublish = () =>
    !caller.inChannel &&
    caller.scope.client?.linked !== true &&
    !isRoutineTurn(caller) &&
    !isDelegatedAgentTurn(caller) &&
    isRequestedByPerson(caller.channels, caller.scope, caller.callerId, caller.turnId);

  const argsRecord =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : null;
  const action = typeof argsRecord?.action === "string" ? argsRecord.action : null;
  const pageId = typeof argsRecord?.pageId === "string" ? argsRecord.pageId : null;
  if (pageId && (action === "publish" || action === "unpublish" || action === "remove")) {
    const target = caller.channels.dashboardPages.store
      .getSnapshot()
      .pages.find((page) => page.id === pageId);
    if (
      target?.agentId === caller.callerId &&
      ((action === "publish" && mayPublish()) ||
        action === "remove" ||
        (target.published && action === "unpublish"))
    ) {
      const safeTitle = redactSecrets(target.title);
      const protectedPage =
        argsRecord?.password === undefined
          ? target.published?.access !== undefined
          : argsRecord.password !== null;
      const actionDescription =
        action === "remove"
          ? `delete Dashboard page "${safeTitle}"`
          : action === "unpublish"
            ? `unpublish Dashboard page "${safeTitle}"`
            : protectedPage
              ? `publish password-protected Dashboard page "${safeTitle}"`
              : `publish Dashboard page "${safeTitle}"`;
      yield* requireOwnerApproval(caller.channels, caller, {
        actionDescription,
        title:
          action === "remove"
            ? "Delete Dashboard page?"
            : action === "unpublish"
              ? "Unpublish Dashboard page?"
              : "Publish Dashboard page?",
        message: `Allow ${caller.callerName} to ${actionDescription}?`,
        danger: action === "remove",
      });
      const current = caller.channels.dashboardPages.store
        .getSnapshot()
        .pages.find((page) => page.id === target.id);
      if (
        current?.agentId !== target.agentId ||
        current.createdAt !== target.createdAt ||
        current.updatedAt !== target.updatedAt ||
        (current.published?.publishedAt ?? null) !== (target.published?.publishedAt ?? null) ||
        (current.published?.contentHash ?? null) !== (target.published?.contentHash ?? null)
      ) {
        return yield* invalid("The Dashboard changed. Review the page again before you retry.");
      }
    }
  }

  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const result = yield* caller.channels.dashboardPages
    .runTool(caller.callerId, input, {
      mayPublish,
      redact: redactSecrets,
      onSaved: (saved) => {
        if (caller.inChannel || caller.scope.client?.linked === true) return false;
        if (saved.action === "updated" && isRoutineTurn(caller)) return false;
        runSync(PubSub.publish(caller.channels.events, { type: "dashboardPages" }));
        return true;
      },
    })
    .pipe(Effect.mapError((error) => invalid(error.message)));
  return yield* readToolResult(result);
});

const resolveCallerExcludedPaths = Effect.fn("OpenBotTools.resolveExcludedPaths")(function* (
  fsApi: FileSystem.FileSystem,
  pathApi: Path.Path,
  workspacePath: string,
  excludedFolders: readonly string[] | undefined,
): Effect.fn.Return<readonly string[]> {
  const excludedRealPaths: string[] = [];
  for (const excluded of excludedFolders ?? []) {
    const trimmed = excluded.trim();
    if (!trimmed) continue;
    const candidate =
      pathApi.isAbsolute(trimmed) || !workspacePath
        ? pathApi.resolve(trimmed)
        : pathApi.resolve(workspacePath, trimmed);
    const resolved = yield* fsApi.realPath(candidate).pipe(Effect.orElseSucceed(() => candidate));
    excludedRealPaths.push(resolved);
  }
  return excludedRealPaths;
});

const isCallerOwnedAttachment = Effect.fn("OpenBotTools.isCallerOwnedAttachment")(function* (
  caller: ThreadCallerContext,
  fsApi: FileSystem.FileSystem,
  rawInput: string,
  resolvedTarget: string,
): Effect.fn.Return<boolean> {
  const librarySnap = yield* caller.channels.library
    .snapshot()
    .pipe(Effect.orElseSucceed(() => null));
  if (librarySnap) {
    for (const entry of librarySnap.entries) {
      if (entry.ownerId !== caller.callerId) continue;
      if (entry.absolutePath === resolvedTarget || entry.id === rawInput) {
        const entryReal = yield* fsApi
          .realPath(entry.absolutePath)
          .pipe(Effect.orElseSucceed(() => entry.absolutePath));
        if (entryReal === resolvedTarget) return true;
      }
    }
  }
  const deliveries = caller.channels.mailbox.findDeliveriesByTurn(caller.callerId, caller.turnId);
  for (const { delivery } of deliveries) {
    for (const attachment of delivery.attachments ?? []) {
      const resolved = yield* caller.channels.mailbox
        .resolveAttachment(attachment.id)
        .pipe(Effect.orElseSucceed(() => null));
      if (!resolved) continue;
      const real = yield* fsApi
        .realPath(resolved.path)
        .pipe(Effect.orElseSucceed(() => resolved.path));
      if (real === resolvedTarget) return true;
    }
    for (const src of caller.channels.mailbox.sourcePaths(delivery.id)) {
      const real = yield* fsApi.realPath(src).pipe(Effect.orElseSucceed(() => src));
      if (real === resolvedTarget) return true;
    }
  }
  if (caller.inChannel) {
    const link = caller.channels.links.byT3Thread(caller.threadId);
    const channelId = link
      ? caller.channels.service.store.channelForThread(link.openbotThreadId)
      : null;
    if (channelId) {
      for (const msg of caller.channels.service.store.messages(channelId)) {
        for (const att of msg.message.attachments ?? []) {
          const resolved = yield* caller.channels.mailbox
            .resolveAttachment(att.id)
            .pipe(Effect.orElseSucceed(() => null));
          if (!resolved) continue;
          const real = yield* fsApi
            .realPath(resolved.path)
            .pipe(Effect.orElseSucceed(() => resolved.path));
          if (real === resolvedTarget) return true;
        }
      }
    }
  }
  return false;
});

const READ_WIDGET_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

const homeScreenWidgetTool = Effect.fn("OpenBotTools.homeScreenWidget")(function* (input: unknown) {
  const caller = yield* currentThreadCaller();
  const refreshValue =
    typeof input === "object" && input !== null && "refresh" in input
      ? (input as { refresh?: unknown }).refresh
      : undefined;
  const hasRefreshCommand =
    typeof refreshValue === "object" &&
    refreshValue !== null &&
    "command" in refreshValue &&
    typeof (refreshValue as { command?: unknown }).command === "string" &&
    (refreshValue as { command: string }).command.trim().length > 0;
  if (hasRefreshCommand) {
    const accessCaller = yield* loadCaller();
    yield* assertNotLinked(accessCaller, "schedule a custom widget refresh");
    yield* assertFullAccess(accessCaller, "Custom widget refresh commands require full access.");
    if (!caller.channels.widgets.canRefresh(caller.callerId)) {
      return yield* invalid(
        "Custom widget refresh commands require a full-access bot with a workspace and no folder restrictions.",
      );
    }
  }
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const bot = caller.isBot ? caller.channels.bots.get(caller.callerId) : undefined;
  const readPicture = Effect.fn("OpenBotTools.readWidgetPicture")(function* (filePath: string) {
    if (Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
      return yield* new CustomWidgetInputFailed({
        reason: "Widget picture loading is unavailable on this host.",
      });
    }
    const pathApi = pathOpt.value;
    const fsApi = fsOpt.value;
    const trimmed = filePath.trim();
    if (!trimmed) {
      return yield* new CustomWidgetInputFailed({ reason: "Widget picture path is empty." });
    }
    const allowedRoots: string[] = [];
    if (caller.workspacePath.length > 0) allowedRoots.push(caller.workspacePath);
    for (const extra of bot?.additionalFolders ?? []) {
      if (extra.trim().length > 0) allowedRoots.push(extra);
    }
    if (caller.channels.folders.sharedRoot) allowedRoots.push(caller.channels.folders.sharedRoot);

    const excludedRealPaths = yield* resolveCallerExcludedPaths(
      fsApi,
      pathApi,
      caller.workspacePath,
      bot?.excludedFolders,
    );

    let candidate = pathApi.isAbsolute(trimmed)
      ? trimmed
      : caller.workspacePath.length > 0
        ? pathApi.resolve(caller.workspacePath, trimmed)
        : allowedRoots.length > 0
          ? pathApi.resolve(allowedRoots[0]!, trimmed)
          : trimmed;

    const storedById = yield* caller.channels.mailbox
      .resolveAttachment(trimmed)
      .pipe(Effect.orElseSucceed(() => null));
    if (storedById?.path) {
      candidate = storedById.path;
    }

    const resolvedTarget = yield* fsApi.realPath(candidate).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("openbot.widgets.resolve-picture-failed", { filePath: trimmed, cause }),
      ),
      Effect.mapError(
        () =>
          new CustomWidgetInputFailed({
            reason: `${trimmed} was not found. Give a file in your workspace, the OpenBot shared folder, or a file from this chat such as a generate_image result.`,
          }),
      ),
    );

    if (excludedRealPaths.some((excluded) => isPathWithin(pathApi, excluded, resolvedTarget))) {
      return yield* new CustomWidgetInputFailed({
        reason: `${trimmed} is inside an excluded folder.`,
      });
    }

    let insideAllowedRoot = false;
    for (const root of allowedRoots) {
      const resolvedRoot = yield* fsApi.realPath(root).pipe(Effect.orElseSucceed(() => root));
      if (isPathWithin(pathApi, resolvedRoot, resolvedTarget)) {
        insideAllowedRoot = true;
        break;
      }
    }
    if (!insideAllowedRoot) {
      insideAllowedRoot = yield* isCallerOwnedAttachment(caller, fsApi, trimmed, resolvedTarget);
    }
    if (!insideAllowedRoot) {
      return yield* new CustomWidgetInputFailed({
        reason: `${trimmed} is outside allowed widget picture folders. Give a file in your workspace, the OpenBot shared folder, or a file from this chat such as a generate_image result.`,
      });
    }
    const stat = yield* fsApi.stat(resolvedTarget).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("openbot.widgets.stat-picture-failed", { filePath: trimmed, cause }),
      ),
      Effect.mapError(
        () =>
          new CustomWidgetInputFailed({
            reason: `Could not read widget picture file: ${trimmed}.`,
          }),
      ),
    );
    if (stat.type !== "File") {
      return yield* new CustomWidgetInputFailed({
        reason: `${trimmed} is not a regular file.`,
      });
    }
    const size = Number(stat.size);
    if (size <= 0) {
      return yield* new CustomWidgetInputFailed({ reason: `${trimmed} is empty.` });
    }
    if (size > READ_WIDGET_IMAGE_MAX_BYTES) {
      return yield* new CustomWidgetInputFailed({
        reason: `${trimmed} is too large. Make a smaller copy first.`,
      });
    }
    return yield* fsApi.readFile(resolvedTarget).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("openbot.widgets.read-picture-failed", { filePath: trimmed, cause }),
      ),
      Effect.mapError(
        () =>
          new CustomWidgetInputFailed({
            reason: `Could not read widget picture file: ${trimmed}.`,
          }),
      ),
    );
  });

  const isTaskThread = caller.channels.agentTasks.get(caller.threadId) !== null;
  const requestedByPerson = isRequestedByPerson(
    caller.channels,
    caller.scope,
    caller.callerId,
    caller.turnId,
  );
  const turnMeta = caller.channels.activeTurnMeta(caller.threadId);
  const ownerId = caller.scope.client?.sessionId?.trim() || "local";
  const ownerIds =
    turnMeta && turnMeta.requesterIds.length > 0
      ? [...turnMeta.requesterIds]
      : requestedByPerson
        ? [ownerId]
        : [];
  const routineTurn = ownerIds.length === 0 && isRoutineTurn(caller);
  const createRefusal =
    caller.inChannel || caller.scope.client?.linked === true || isExternalImTurn(caller)
      ? "Only a turn in your own OpenBot chat can create a Home Screen widget."
      : isTaskThread
        ? "Create a Home Screen widget from your own chat, not from a task thread."
        : !requestedByPerson || routineTurn
          ? "Only a person's message in your own OpenBot chat can create a Home Screen widget."
          : null;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());

  const result = yield* caller.channels.widgets
    .runTool(input, {
      agentId: caller.callerId,
      threadId: caller.threadId,
      ownerIds,
      createRefusal,
      routineTurn,
      mayUse: (widget) => routineTurn || ownerIds.some((id) => widget.ownerIds.includes(id)),
      onSaved: () => {
        runSync(PubSub.publish(caller.channels.events, { type: "widgets" }));
      },
      readPicture,
    })
    .pipe(Effect.mapError((error) => invalid(error.message)));
  return yield* readToolResult(result);
});

const API_REFERENCE_CODING_HINT =
  /\b(?:code|coding|implement|integrate|migrate|debug|snippet|javascript|typescript|function|payload|parameters?|request body|type definitions?)\b/i;

const routineRequest = Effect.fn("OpenBotTools.routineRequest")(function* (
  channels: OpenBotChannels["Service"],
  callerCtx: ThreadCallerContext,
) {
  const context = yield* loadCaller();
  yield* assertNotLinked(context, "manage webhook routines");
  const { caller, scope, threads } = context;
  const botId = callerCtx.callerId;
  const turn = callerCtx.isBot ? scope.openbotRunId : (caller?.activeRunId ?? scope.openbotRunId);
  const denied = invalid(
    "Only a person's message in a direct bot chat or a thread they opened can change webhook routines.",
  );
  if (
    !caller ||
    scope.openbotChannel ||
    !turn ||
    caller.activeRunId != turn ||
    (callerCtx.isBot && caller.projectId != channels.bots.get(botId)?.projectId) ||
    caller.id.startsWith("inbox-")
  )
    return yield* denied;
  const deliveries = callerCtx.isBot ? channels.mailbox.findDeliveriesByTurn(botId, turn) : [];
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
  const callerCtx = yield* currentThreadCaller();
  const { channels, callerId: botId } = callerCtx;
  const parsed = routineToolSchema.safeParse({ name, input });
  if (!parsed.success) return yield* invalid(parsed.error.message);
  const command = parsed.data;
  const agentId = command.input.agentId ?? botId;
  if ((callerCtx.isBot || command.input.agentId !== undefined) && !channels.bots.get(agentId))
    return yield* invalid("Unknown routine agent.");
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
    const request = yield* routineRequest(channels, callerCtx);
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
  if (command.name == "delete_routine") {
    const { routineId } = command.input;
    const deleted = yield* store
      .deleteRoutine(agentId, routineId)
      .pipe(Effect.mapError((error) => invalid(stated(error))));
    if (!deleted) return yield* invalid("No such routine for this bot.");
    yield* PubSub.publish(channels.events, { type: "botRoutines", botId: agentId });
    return { deleted: true, agentId, routineId };
  }
  const request =
    agentId == botId &&
    openbotRunId &&
    (command.name == "create_routine" || command.name == "update_routine")
      ? Option.getOrNull(yield* routineRequest(channels, callerCtx).pipe(Effect.option))
      : null;
  const result = yield* Effect.try({
    try: () => {
      if (command.name == "list_routines") return store.describe(agentId, command.input.routineId);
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
  const callerCtx = yield* currentThreadCaller();
  const { channels, callerId: botId } = callerCtx;
  const { caller, scope, threads } = yield* loadCaller();
  const turnId = callerCtx.isBot ? scope.openbotRunId : callerCtx.turnId;
  if (
    callerCtx.isBot &&
    (!caller ||
      !turnId ||
      caller.activeRunId != turnId ||
      caller.projectId != channels.bots.get(botId)?.projectId)
  )
    return yield* invalid("Wait tools require the bot's active turn.");
  const threadId = caller?.id ?? callerCtx.threadId;
  const inExecutionThread = scope.openbotChannel == true || threadId.startsWith("inbox-");
  const handle = () =>
    channels.agentRoutines.waits.handleTool(
      {
        tool,
        threadId,
        turnId: turnId ?? scope.requestNamespace,
        callId: scope.requestNamespace,
        namespace: "openbot",
        arguments: input,
      },
      { agentId: botId, inExecutionThread },
    );
  const active =
    callerCtx.isBot && turnId ? channels.mailbox.findDeliveriesByTurn(botId, turnId) : [];
  if (active.some((context) => context.taskId != threadId))
    return yield* invalid("The active delivery belongs to another conversation.");
  const request =
    tool == "await_event" && !inExecutionThread && active.length == 0 && turnId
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
      request && turnId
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
  const { channels, callerId: botId, scope } = yield* currentThreadCaller();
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
  const knownAgents = new Set(channels.bots.all().map((bot) => bot.id));
  knownAgents.add(botId);
  const result = yield* handleWorkflowTool(
    name,
    input,
    runtime,
    botId,
    callKey,
    knownAgents,
    channels.adminPolicies.effectiveTimezone(),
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
  const { channels, callerId: botId } = yield* currentThreadCaller();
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
  const { channels, callerId: botId } = yield* currentThreadCaller();
  const result = yield* handleDataTool(name, input, botId, channels.tables).pipe(
    Effect.mapError((error) => invalid(stated(error.cause))),
  );
  if (!result) return yield* invalid("Unknown OpenBot data tool.");
  if (result.success && (name == "execute_data" || name == "delete_table"))
    yield* PubSub.publish(channels.events, { type: "sharedTables" });
  return yield* readToolResult(result);
});

const dashboardTool = Effect.fn("OpenBotTools.dashboard")(function* (input: unknown) {
  const { channels, callerId: botId } = yield* currentThreadCaller();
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
  const caller = yield* currentThreadCaller();
  const { channels, callerId } = caller;
  if (caller.isBot) {
    return yield* channels.skills
      .tool(callerId, name, input)
      .pipe(Effect.mapError((error) => invalid(error.message)));
  }
  const requestedAgentId = asRecord(input).agentId;
  if (typeof requestedAgentId === "string" && channels.bots.get(requestedAgentId)) {
    return yield* channels.skills
      .tool(requestedAgentId, name, input)
      .pipe(Effect.mapError((error) => invalid(error.message)));
  }
  const api = localSkillTools(channels.skills.market);
  const result = yield* runLocalSkillTool(api, callerId, name, input, (target) => {
    const id = target ?? callerId;
    if (target !== undefined && !channels.bots.get(id)?.workspacePath) {
      throw new Error("The target bot has no workspace.");
    }
    return id;
  }).pipe(Effect.mapError((error) => invalid(stated(error.cause))));
  if (name !== "list_local_skills" && name !== "read_local_skill") {
    yield* channels.skills.refresh.pipe(Effect.ignore);
  }
  return result;
});

const crmTool = Effect.fn("OpenBotTools.crm")(function* (name: string, input: unknown) {
  const { channels, callerId, threadId } = yield* currentThreadCaller();
  const result = yield* handleCrmTool(
    name,
    input,
    channels.crm.handle,
    callerId,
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

const decodeMcpServerName = Schema.decodeUnknownEffect(McpServerName);

const serverSettings = Effect.serviceOption(ServerSettingsService).pipe(
  Effect.flatMap(Effect.fromOption),
  Effect.mapError(() => invalid("Server settings are not available on this server.")),
);

const buildLoginAutofillScript = (input: {
  readonly expectedOrigin: string;
  readonly username: string;
  readonly password: string;
  readonly totp: string | null;
  readonly usernameSelector?: string | undefined;
  readonly passwordSelector?: string | undefined;
  readonly totpSelector?: string | undefined;
  readonly submit?: boolean | undefined;
}): string => `(() => {
  const payload = ${JSON.stringify(input)};
  if (window.location.origin !== payload.expectedOrigin) {
    return { error: "Page origin changed before credential autofill." };
  }
  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.offsetParent !== null || el.getClientRects().length > 0;
  };
  const pick = (explicit, defaults) => {
    const selectors = explicit ? [explicit] : defaults;
    let fallback = null;
    for (const sel of selectors) {
      let list;
      try { list = document.querySelectorAll(sel); } catch { continue; }
      for (const el of list) {
        if (!(el instanceof HTMLInputElement)) continue;
        if (!fallback) fallback = el;
        if (isVisible(el)) return el;
      }
    }
    return fallback;
  };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const fill = (el, val) => {
    if (!el) return false;
    el.focus();
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  const filled = [];
  const userEl = payload.username
    ? pick(payload.usernameSelector, [
        'input[type="email"]',
        'input[autocomplete="username"]',
        'input[name*="user" i]',
        'input[name*="email" i]',
        'input[id*="user" i]',
        'input[id*="email" i]',
        'input[type="text"]',
      ])
    : null;
  if (userEl && fill(userEl, payload.username)) filled.push("username");
  const passEl = payload.password
    ? pick(payload.passwordSelector, ['input[type="password"]'])
    : null;
  if (passEl && fill(passEl, payload.password)) filled.push("password");
  const totpEl = payload.totp
    ? pick(payload.totpSelector, [
        'input[autocomplete="one-time-code"]',
        'input[name*="totp" i]',
        'input[name*="otp" i]',
        'input[name*="2fa" i]',
        'input[name*="code" i]',
      ])
    : null;
  if (totpEl && fill(totpEl, payload.totp)) filled.push("totp");
  if (payload.submit) {
    const anchor = passEl || totpEl || userEl;
    const form = anchor?.form || document.querySelector("form");
    if (form && typeof form.requestSubmit === "function") form.requestSubmit();
    else if (form && typeof form.submit === "function") form.submit();
    else {
      const btn = document.querySelector('button[type="submit"], input[type="submit"]');
      if (btn instanceof HTMLElement) btn.click();
    }
  }
  return { filled };
})()`;

const buildCardAutofillScript = (input: {
  readonly expectedOrigin: string;
  readonly number: string;
  readonly nameOnCard: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly securityCode: string;
}): string => `(() => {
  const payload = ${JSON.stringify(input)};
  if (window.location.origin !== payload.expectedOrigin) {
    return { error: "Page origin changed before payment card autofill." };
  }
  if (window.location.protocol !== "https:" || !window.isSecureContext) {
    return { error: "Payment card autofill requires a secure HTTPS page." };
  }
  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const formMethod = (el.form?.getAttribute("method") || "").trim().toLowerCase();
    if (formMethod === "get") return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.offsetParent !== null || el.getClientRects().length > 0;
  };
  const pick = (selectors) => {
    let fallback = null;
    for (const sel of selectors) {
      let list;
      try { list = document.querySelectorAll(sel); } catch { continue; }
      for (const el of list) {
        if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) continue;
        if (!fallback) fallback = el;
        if (isVisible(el)) return el;
      }
    }
    return fallback;
  };
  const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  const fill = (el, val) => {
    if (!el) return false;
    el.focus();
    if (el instanceof HTMLSelectElement) {
      const str = String(val);
      const match = Array.from(el.options).find(
        (opt) => opt.value === str || opt.value === str.padStart(2, "0") || opt.text.trim() === str,
      );
      const next = match ? match.value : str;
      if (selectSetter) selectSetter.call(el, next);
      else el.value = next;
    } else if (inputSetter) {
      inputSetter.call(el, String(val));
    } else {
      el.value = String(val);
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  const filled = [];
  const numberEl = pick([
    'input[autocomplete="cc-number"]',
    'input[name*="cardnumber" i]',
    'input[name*="card_number" i]',
    'input[name*="cc-number" i]',
    'input[id*="cardnumber" i]',
    'input[id*="card-number" i]',
  ]);
  if (payload.number && fill(numberEl, payload.number)) filled.push("number");
  const nameEl = pick([
    'input[autocomplete="cc-name"]',
    'input[name*="cardholder" i]',
    'input[name*="cc-name" i]',
    'input[name*="name_on_card" i]',
  ]);
  if (payload.nameOnCard && fill(nameEl, payload.nameOnCard)) filled.push("nameOnCard");
  const mm = String(payload.expMonth).padStart(2, "0");
  const yy = String(payload.expYear).slice(-2);
  const expEl = pick([
    'input[autocomplete="cc-exp"]',
    'input[name*="expir" i]',
    'input[name*="cc-exp" i]',
    'input[id*="expir" i]',
  ]);
  if (expEl && fill(expEl, mm + "/" + yy)) {
    filled.push("expiry");
  } else {
    const monthEl = pick([
      'input[autocomplete="cc-exp-month"]',
      'select[autocomplete="cc-exp-month"]',
      'input[name*="exp_month" i]',
      'select[name*="exp_month" i]',
    ]);
    const yearEl = pick([
      'input[autocomplete="cc-exp-year"]',
      'select[autocomplete="cc-exp-year"]',
      'input[name*="exp_year" i]',
      'select[name*="exp_year" i]',
    ]);
    if (monthEl && fill(monthEl, mm)) filled.push("expMonth");
    if (yearEl && fill(yearEl, String(payload.expYear))) filled.push("expYear");
  }
  const cvvEl = pick([
    'input[autocomplete="cc-csc"]',
    'input[name*="cvv" i]',
    'input[name*="cvc" i]',
    'input[name*="csc" i]',
    'input[name*="security_code" i]',
    'input[id*="cvv" i]',
    'input[id*="cvc" i]',
  ]);
  if (payload.securityCode && fill(cvvEl, payload.securityCode)) filled.push("securityCode");
  return { filled };
})()`;

const isLocalhostHost = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
};

const readActiveBrowserOrigin = Effect.fn("OpenBotTools.readActiveBrowserOrigin")(function* (
  requireHttpsOnly: boolean,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const broker = yield* Effect.serviceOption(PreviewAutomationBroker.PreviewAutomationBroker);
  if (Option.isNone(broker) || scope.thread === undefined) {
    return yield* invalid("No active browser session is available for credential autofill.");
  }
  const locationInfo = yield* broker.value
    .invoke<unknown>({
      scope: { ...scope, thread: scope.thread },
      operation: "evaluate",
      input: {
        expression:
          "({ href: window.location.href, origin: window.location.origin, protocol: window.location.protocol, hostname: window.location.hostname, isSecureContext: window.isSecureContext })",
        awaitPromise: false,
      },
    })
    .pipe(
      Effect.mapError((error) =>
        invalid(`Could not read the active browser page origin: ${stated(error)}`),
      ),
    );
  const record =
    typeof locationInfo === "object" && locationInfo !== null && !Array.isArray(locationInfo)
      ? (locationInfo as Record<string, unknown>)
      : null;
  const rawHref =
    typeof record?.href === "string"
      ? record.href
      : typeof record?.origin === "string"
        ? record.origin
        : "";
  const parsedUrl = yield* Effect.try({
    try: () => new URL(rawHref),
    catch: () => invalid("The active browser tab does not have a valid web origin."),
  });
  if (parsedUrl.origin === "null") {
    return yield* invalid("Credential autofill is refused on opaque page origins.");
  }
  if (record?.isSecureContext === false) {
    return yield* invalid("Credential autofill requires a secure browser context.");
  }
  const isHttps = parsedUrl.protocol === "https:";
  const isAllowedLocalHttp =
    !requireHttpsOnly && parsedUrl.protocol === "http:" && isLocalhostHost(parsedUrl.hostname);
  if (!isHttps && !isAllowedLocalHttp) {
    return yield* invalid(
      requireHttpsOnly
        ? "Payment card autofill requires an HTTPS page."
        : "Credential autofill requires an HTTPS page (or localhost).",
    );
  }
  return { origin: parsedUrl.origin, hostname: parsedUrl.hostname, protocol: parsedUrl.protocol };
});

const runZeroExposureBrowserScript = Effect.fn("OpenBotTools.runZeroExposureBrowserScript")(
  function* (expression: string) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* Effect.serviceOption(PreviewAutomationBroker.PreviewAutomationBroker);
    if (Option.isNone(broker) || scope.thread === undefined) {
      return yield* invalid("No active browser session is available for credential autofill.");
    }
    const result = yield* broker.value
      .invoke<unknown>({
        scope: { ...scope, thread: scope.thread },
        operation: "evaluate",
        input: { expression, awaitPromise: false },
      })
      .pipe(
        Effect.mapError((error) => invalid(`Browser credential autofill failed: ${stated(error)}`)),
      );
    if (typeof result === "object" && result !== null) {
      if ("error" in result && typeof result.error === "string" && result.error.length > 0) {
        return yield* invalid(result.error);
      }
      if ("filled" in result && Array.isArray(result.filled)) {
        return result.filled.filter((entry): entry is string => typeof entry === "string");
      }
    }
    return yield* invalid("Browser credential autofill did not return a valid result.");
  },
);

const SEARCH_TERMS_PATTERN = /"([^"]+)"|(\S+)/gu;

const parseSearchTerms = (query: string): string[] =>
  [...query.toLowerCase().matchAll(SEARCH_TERMS_PATTERN)].flatMap((match) => {
    const term = (match[1] ?? match[2]?.replace(/^"+|"+$/gu, "") ?? "").trim();
    return term ? [term] : [];
  });

const findSearchIndex = (text: string, terms: readonly string[]): number => {
  const lower = text.toLowerCase();
  let first = terms.length > 0 ? lower.length : 0;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx < 0) return -1;
    first = Math.min(first, idx);
  }
  return first;
};

const makeSearchSnippet = (text: string, matchIndex: number, maxLength = 240): string => {
  if (text.length <= maxLength) return text;
  const half = Math.floor(maxLength / 2);
  const start = Math.max(0, Math.min(matchIndex - half, text.length - maxLength));
  const end = Math.min(text.length, start + maxLength);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
};

const formatFoldersSnapshot = (
  layout: ReturnType<OpenBotChannels["Service"]["sidebar"]["getSnapshot"]>,
) => ({
  folders: layout.sections.map((section) => ({
    id: section.id,
    name: section.name,
    parentId: section.parentId ?? null,
    botIds: Object.entries(layout.agentAssignments)
      .filter(([, assignedSectionId]) => assignedSectionId === section.id)
      .map(([assignedBotId]) => assignedBotId),
  })),
  assignments: layout.agentAssignments,
});

const slugifyBotName = (name: string, fallbackId: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "") || fallbackId;

const DEFAULT_BROWSER_PROFILE = "default";
const BROWSER_PROFILES_FILE = "openbot-browser-profiles.json";

const BrowserProfileEntrySchema = Schema.Struct({
  name: Schema.String,
  createdAt: Schema.String,
});
type BrowserProfileEntry = typeof BrowserProfileEntrySchema.Type;

const BrowserProfilesStateSchema = Schema.Struct({
  activeProfile: Schema.String,
  activeByBot: Schema.Record(Schema.String, Schema.String),
  profiles: Schema.Array(BrowserProfileEntrySchema),
});
type BrowserProfilesState = typeof BrowserProfilesStateSchema.Type;
const BrowserProfilesJson = Schema.fromJsonString(BrowserProfilesStateSchema);
const decodeBrowserProfilesState = Schema.decodeUnknownEffect(BrowserProfilesJson);
const encodeBrowserProfilesState = Schema.encodeEffect(BrowserProfilesJson);

const LIBRARY_FOLDERS_LIST_DEFAULT_LIMIT = 100;

const requireStateServices = Effect.fn("OpenBotTools.stateServices")(function* () {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path)) {
    return yield* invalid("Server storage services are not available.");
  }
  return { stateDir: config.value.stateDir, fs: fs.value, path: path.value };
});

const normalizeBrowserProfilesState = (
  raw: BrowserProfilesState,
  fallbackCreatedAt: string,
): BrowserProfilesState => {
  const seen = new Set<string>();
  const profiles: BrowserProfileEntry[] = [];
  for (const entry of raw.profiles) {
    const trimmed = entry.name.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    profiles.push({
      name: key === DEFAULT_BROWSER_PROFILE ? DEFAULT_BROWSER_PROFILE : trimmed,
      createdAt: entry.createdAt || fallbackCreatedAt,
    });
  }
  if (!seen.has(DEFAULT_BROWSER_PROFILE)) {
    profiles.unshift({ name: DEFAULT_BROWSER_PROFILE, createdAt: fallbackCreatedAt });
  }
  const byLower = new Map(profiles.map((entry) => [entry.name.toLowerCase(), entry.name]));
  const activeProfile =
    byLower.get(raw.activeProfile.trim().toLowerCase()) ?? DEFAULT_BROWSER_PROFILE;
  const activeByBot: Record<string, string> = {};
  for (const [entryBotId, entryProfile] of Object.entries(raw.activeByBot)) {
    const resolved = byLower.get(entryProfile.trim().toLowerCase());
    if (resolved !== undefined) {
      activeByBot[entryBotId] = resolved;
    }
  }
  return { activeProfile, activeByBot, profiles };
};

const readBrowserProfiles = Effect.fn("OpenBotTools.readBrowserProfiles")(function* (
  fs: FileSystem.FileSystem,
  filePath: string,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  const exists = yield* fs
    .exists(filePath)
    .pipe(Effect.mapError((error) => invalid(stated(error))));
  if (!exists) {
    return normalizeBrowserProfilesState(
      { activeProfile: DEFAULT_BROWSER_PROFILE, activeByBot: {}, profiles: [] },
      now,
    );
  }
  const content = yield* fs
    .readFileString(filePath)
    .pipe(Effect.mapError((error) => invalid(stated(error))));
  const decoded = yield* decodeBrowserProfilesState(content).pipe(
    Effect.mapError(() => invalid("Browser profiles state file is invalid.")),
  );
  return normalizeBrowserProfilesState(decoded, now);
});

const writeJsonText = Effect.fn("OpenBotTools.writeJsonText")(
  function* (fs: FileSystem.FileSystem, path: Path.Path, filePath: string, content: string) {
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, `${content}\n`);
  },
  Effect.mapError((error) => invalid(stated(error))),
);

const writeBrowserProfiles = Effect.fn("OpenBotTools.writeBrowserProfiles")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  filePath: string,
  state: BrowserProfilesState,
) {
  const encoded = yield* encodeBrowserProfilesState(state).pipe(
    Effect.mapError((error) => invalid(stated(error))),
  );
  yield* writeJsonText(fs, path, filePath, encoded);
});

const isPathWithin = (pathApi: Path.Path, root: string, target: string): boolean => {
  const rel = pathApi.relative(root, target);
  if (rel === "") return true;
  if (
    rel === ".." ||
    rel.startsWith(`..${pathApi.sep}`) ||
    rel.startsWith("../") ||
    rel.startsWith("..\\")
  ) {
    return false;
  }
  return !pathApi.isAbsolute(rel);
};

const ServerBrowserSavedProfilesJson = Schema.fromJsonString(
  Schema.Struct({
    profiles: Schema.Array(BrowserProfile),
    defaultProfileId: BrowserProfileId,
  }),
);
const decodeServerBrowserSavedProfiles = Schema.decodeUnknownEffect(ServerBrowserSavedProfilesJson);

const toBrowserProfileId = (name: string): BrowserProfileId => {
  const lower = name.trim().toLowerCase();
  if (lower === DEFAULT_BROWSER_PROFILE_ID) return DEFAULT_BROWSER_PROFILE_ID;
  if (lower === INCOGNITO_BROWSER_PROFILE_ID) return INCOGNITO_BROWSER_PROFILE_ID;
  const cleaned = name
    .trim()
    .replace(/[\p{Cc}]+/gu, "")
    .slice(0, 64);
  return cleaned || slugifyBotName(name, "profile");
};

const toServerBrowserProfile = (entry: BrowserProfileEntry): BrowserProfile => {
  const id = toBrowserProfileId(entry.name);
  const kind = id === INCOGNITO_BROWSER_PROFILE_ID ? "incognito" : "persistent";
  const name = entry.name.trim().slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH) || id;
  return { id, name, kind };
};

const syncServerBrowserProfiles = Effect.fn("OpenBotTools.syncServerBrowserProfiles")(function* (
  serverBrowser: ServerBrowser.ServerBrowser["Service"],
  profiles: ReadonlyArray<BrowserProfileEntry>,
  activeProfileName: string,
) {
  const resolvedProfiles = resolveBrowserProfiles(profiles.map(toServerBrowserProfile));
  const defaultProfileId = toBrowserProfileId(activeProfileName);
  yield* Effect.scoped(
    serverBrowser.profileReporter.pipe(
      Effect.flatMap((report) =>
        report({
          profiles: resolvedProfiles,
          defaultProfileId,
        }),
      ),
    ),
  ).pipe(Effect.ignore);
});

const requireAgentComputerUse = (channels: OpenBotChannels["Service"], callerId: string) =>
  channels.computerUse
    .assertAgentAllowed(callerId)
    .pipe(Effect.mapError((error) => invalid(error.message)));

const requireAgentExternalMessaging = (channels: OpenBotChannels["Service"], callerId: string) =>
  channels.adminPolicies.agentOverrides(callerId).allowExternalMessaging === false
    ? Effect.fail(invalid("External messaging is disabled for this agent by host admin policy."))
    : Effect.void;

const MESSAGING_HISTORY_MESSAGE_CHARS = 2_000;
const MESSAGING_HISTORY_TOTAL_CHARS = 24_000;
const DISCORD_EMBEDS_MAX = 10;
const DISCORD_EMBED_TOTAL_TEXT_MAX = 6_000;
const DISCORD_EMBED_URL_MAX = 2_048;

const isHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      value.length <= DISCORD_EMBED_URL_MAX
    );
  } catch {
    return false;
  }
};

const resolveActiveMessagingRoute = (
  channels: OpenBotChannels["Service"],
  caller: ThreadCallerContext,
) => {
  if (caller.turnId) {
    const deliveries = channels.mailbox.findDeliveriesByTurn(caller.callerId, caller.turnId);
    for (const { delivery } of deliveries) {
      const route = channels.messaging.getInboundRoute(`delivery:${delivery.id}`);
      if (route) return route;
    }
  }
  if (caller.inChannel) {
    const link = channels.links.byT3Thread(caller.threadId);
    const channelId = link ? channels.service.store.channelForThread(link.openbotThreadId) : null;
    if (channelId && channels.service.store.exists(channelId)) {
      const latestTask = channels.service.store
        .tasks(channelId)
        .filter((task) => task.ownerAgentId === caller.callerId)
        .at(-1);
      if (latestTask) {
        const route = channels.messaging.getInboundRoute(
          `channel:${channelId}:task:${latestTask.rootTaskId ?? latestTask.id}`,
        );
        if (route) return route;
      }
    }
  }
  return null;
};

const isDirectMessageMessagingTarget = (
  platform: string,
  chatId: string | null,
  activeChatId: string | null,
): boolean => {
  const effectiveChatId = (activeChatId ?? chatId ?? "").trim();
  if (platform === "whatsapp-agent") return true;
  if (!effectiveChatId) return false;
  if (platform === "slack") return /^D[A-Z0-9]+$/u.test(effectiveChatId);
  if (platform === "telegram") return /^\d+$/u.test(effectiveChatId);
  if (platform === "whatsapp") {
    return !effectiveChatId.endsWith("@g.us");
  }
  if (platform === "discord") {
    return /^dm:/iu.test(effectiveChatId);
  }
  return false;
};

const boundMessagingHistory = <
  T extends { readonly id: string; readonly authorName: string; readonly text: string },
>(
  messages: ReadonlyArray<T>,
): T[] => {
  const kept: T[] = [];
  let totalChars = 0;
  for (const message of [...messages].reverse()) {
    const text =
      message.text.length > MESSAGING_HISTORY_MESSAGE_CHARS
        ? `${message.text.slice(0, MESSAGING_HISTORY_MESSAGE_CHARS)}…`
        : message.text;
    totalChars += message.id.length + message.authorName.length + text.length;
    if (totalChars > MESSAGING_HISTORY_TOTAL_CHARS && kept.length > 0) break;
    kept.unshift({ ...message, text });
  }
  return kept;
};

const extractMessagingPings = (text: string, platform?: string): string[] => {
  if (!text) return [];
  const pings = new Set<string>();
  for (const match of text.matchAll(/<@!?([A-Za-z0-9_-]+)>/gu)) {
    if (match[1]) pings.add(match[1]);
  }
  if (platform === "telegram" || platform === "whatsapp" || !platform) {
    for (const match of text.matchAll(/(?:^|[\s(])@([A-Za-z0-9_]{2,64})\b/gu)) {
      if (match[1]) pings.add(`@${match[1]}`);
    }
  }
  return [...pings];
};

const validateAndRedactDiscordEmbeds = Effect.fn("OpenBotTools.validateDiscordEmbeds")(function* (
  embeds: ReadonlyArray<Record<string, unknown>>,
): Effect.fn.Return<Array<Record<string, unknown>>, OrchestratorMcpFailure> {
  if (embeds.length === 0) return [];
  if (embeds.length > DISCORD_EMBEDS_MAX) {
    return yield* invalid(`At most ${DISCORD_EMBEDS_MAX} embeds are allowed.`);
  }
  let totalText = 0;
  const sanitized: Array<Record<string, unknown>> = [];
  for (let index = 0; index < embeds.length; index += 1) {
    const raw = embeds[index]!;
    const out: Record<string, unknown> = {};
    // Tight per-field validation loop covered by the outer validateDiscordEmbeds span.
    const takeText = Effect.fnUntraced(function* (value: unknown, max: number, label: string) {
      if (value === undefined) return undefined;
      if (typeof value !== "string" || value.trim().length === 0) {
        return yield* invalid(`embeds[${index}].${label} must be a non-empty string.`);
      }
      const clean = redactSecrets(value.trim());
      if (clean.length > max) {
        return yield* invalid(`embeds[${index}].${label} exceeds ${max} characters.`);
      }
      totalText += clean.length;
      return clean;
    });
    const takeUrl = Effect.fnUntraced(function* (value: unknown, label: string) {
      if (value === undefined) return undefined;
      if (typeof value !== "string" || !isHttpUrl(value.trim())) {
        return yield* invalid(`embeds[${index}].${label} must be a valid http(s) URL.`);
      }
      return value.trim();
    });

    const title = yield* takeText(raw.title, 256, "title");
    if (title !== undefined) out.title = title;
    const description = yield* takeText(raw.description, 4_096, "description");
    if (description !== undefined) out.description = description;
    const url = yield* takeUrl(raw.url, "url");
    if (url !== undefined) out.url = url;
    if (raw.color !== undefined) {
      if (
        typeof raw.color !== "number" ||
        !Number.isInteger(raw.color) ||
        raw.color < 0 ||
        raw.color > 0xffffff
      ) {
        return yield* invalid(`embeds[${index}].color must be an integer between 0 and 0xffffff.`);
      }
      out.color = raw.color;
    }
    if (raw.timestamp !== undefined) {
      if (typeof raw.timestamp !== "string" || Number.isNaN(Date.parse(raw.timestamp))) {
        return yield* invalid(`embeds[${index}].timestamp must be a valid ISO timestamp.`);
      }
      out.timestamp = raw.timestamp;
    }
    if (raw.author !== undefined) {
      if (typeof raw.author !== "object" || raw.author === null || Array.isArray(raw.author)) {
        return yield* invalid(`embeds[${index}].author must be an object.`);
      }
      const author = raw.author as Record<string, unknown>;
      const name = yield* takeText(author.name, 256, "author.name");
      if (name === undefined) {
        return yield* invalid(`embeds[${index}].author.name is required.`);
      }
      const authorUrl = yield* takeUrl(author.url, "author.url");
      const iconUrl = yield* takeUrl(author.icon_url, "author.icon_url");
      out.author = {
        name,
        ...(authorUrl ? { url: authorUrl } : {}),
        ...(iconUrl ? { icon_url: iconUrl } : {}),
      };
    }
    if (raw.footer !== undefined) {
      if (typeof raw.footer !== "object" || raw.footer === null || Array.isArray(raw.footer)) {
        return yield* invalid(`embeds[${index}].footer must be an object.`);
      }
      const footer = raw.footer as Record<string, unknown>;
      const text = yield* takeText(footer.text, 2_048, "footer.text");
      if (text === undefined) {
        return yield* invalid(`embeds[${index}].footer.text is required.`);
      }
      const iconUrl = yield* takeUrl(footer.icon_url, "footer.icon_url");
      out.footer = { text, ...(iconUrl ? { icon_url: iconUrl } : {}) };
    }
    if (raw.thumbnail !== undefined) {
      if (
        typeof raw.thumbnail !== "object" ||
        raw.thumbnail === null ||
        Array.isArray(raw.thumbnail)
      ) {
        return yield* invalid(`embeds[${index}].thumbnail must be an object.`);
      }
      const thumbUrl = yield* takeUrl(
        (raw.thumbnail as Record<string, unknown>).url,
        "thumbnail.url",
      );
      if (!thumbUrl) return yield* invalid(`embeds[${index}].thumbnail.url is required.`);
      out.thumbnail = { url: thumbUrl };
    }
    if (raw.image !== undefined) {
      if (typeof raw.image !== "object" || raw.image === null || Array.isArray(raw.image)) {
        return yield* invalid(`embeds[${index}].image must be an object.`);
      }
      const imageUrl = yield* takeUrl((raw.image as Record<string, unknown>).url, "image.url");
      if (!imageUrl) return yield* invalid(`embeds[${index}].image.url is required.`);
      out.image = { url: imageUrl };
    }
    if (raw.fields !== undefined) {
      if (!Array.isArray(raw.fields) || raw.fields.length > 25) {
        return yield* invalid(`embeds[${index}].fields must be an array of at most 25 items.`);
      }
      const fields: Array<{ name: string; value: string; inline?: boolean }> = [];
      for (let f = 0; f < raw.fields.length; f += 1) {
        const entry = raw.fields[f];
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          return yield* invalid(`embeds[${index}].fields[${f}] must be an object.`);
        }
        const field = entry as Record<string, unknown>;
        const name = yield* takeText(field.name, 256, `fields[${f}].name`);
        const value = yield* takeText(field.value, 1_024, `fields[${f}].value`);
        if (name === undefined || value === undefined) {
          return yield* invalid(`embeds[${index}].fields[${f}] requires non-empty name and value.`);
        }
        fields.push({
          name,
          value,
          ...(typeof field.inline === "boolean" ? { inline: field.inline } : {}),
        });
      }
      out.fields = fields;
    }

    const hasContent = Boolean(
      out.title ||
      out.description ||
      out.author ||
      out.footer ||
      out.image ||
      out.thumbnail ||
      (Array.isArray(out.fields) && out.fields.length > 0),
    );
    if (!hasContent) {
      return yield* invalid(
        `embeds[${index}] needs a title, description, author, footer, image, thumbnail, or field.`,
      );
    }
    sanitized.push(out);
  }
  if (totalText > DISCORD_EMBED_TOTAL_TEXT_MAX) {
    return yield* invalid(
      `The text of all embeds is longer than ${DISCORD_EMBED_TOTAL_TEXT_MAX} characters.`,
    );
  }
  return sanitized;
});

const requireComputerUseInput = (
  channels: OpenBotChannels["Service"],
  callerId: string,
  requestedApp?: string,
) =>
  requireAgentComputerUse(channels, callerId).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        const snap = channels.computerUse.snapshot();
        if (snap.emergencyStopped) {
          return Effect.fail(
            invalid("Computer Use is paused by Emergency Stop. Resume in Settings → Bots."),
          );
        }
        if (!snap.enabled || !snap.allowInputControl) {
          return Effect.fail(
            invalid("Desktop input control is disabled. Enable it in Settings → Bots."),
          );
        }
        if (snap.targetApp && requestedApp && snap.targetApp !== requestedApp) {
          return Effect.fail(
            invalid(
              `Computer Use is locked to "${snap.targetApp}". Unlock or switch targetApp to control "${requestedApp}".`,
            ),
          );
        }
        return Effect.succeed({ app: requestedApp ?? snap.targetApp ?? undefined });
      }),
    ),
  );

const MAX_READ_IMAGE_BYTES = 10 * 1024 * 1024;
type SupportedImageMimeType = "image/png" | "image/jpeg" | "image/webp";

const detectImageMetadata = (
  bytes: Uint8Array,
): {
  readonly mimeType: SupportedImageMimeType;
  readonly width: number | null;
  readonly height: number | null;
} | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const isIhdr =
      bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
    return {
      mimeType: "image/png",
      width: isIhdr ? view.getUint32(16, false) : null,
      height: isIhdr ? view.getUint32(20, false) : null,
    };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    let width: number | null = null;
    let height: number | null = null;
    while (offset + 1 < bytes.length) {
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) break;
      const marker = bytes[offset]!;
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc &&
        segLen >= 7
      ) {
        height = view.getUint16(offset + 3, false);
        width = view.getUint16(offset + 5, false);
        break;
      }
      offset += segLen;
    }
    return { mimeType: "image/jpeg", width, height };
  }
  if (
    bytes.length >= 16 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    let width: number | null = null;
    let height: number | null = null;
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (
      chunk === "VP8 " &&
      bytes.length >= 30 &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      width = view.getUint16(26, true) & 0x3fff;
      height = view.getUint16(28, true) & 0x3fff;
    } else if (chunk === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    } else if (chunk === "VP8X" && bytes.length >= 30) {
      width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    }
    return { mimeType: "image/webp", width, height };
  }
  return null;
};

export const botLayer = McpToolAccess.toLayer(OpenBotBotToolkit, {
  list_routines: McpToolAccess.readsAsCaller((input) => routineTool("list_routines", input)),
  list_api_keys: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const keys = yield* channels.webhooks.keys
        .list(callerId)
        .pipe(Effect.mapError(() => invalid("Could not list the saved keys.")));
      return { keys };
    }),
  ),
  save_api_key: McpToolAccess.actsAsCaller((rawInput) =>
    Effect.gen(function* () {
      const input = asRecord(rawInput);
      const { channels, callerId, callerName } = yield* currentThreadCaller();
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const key = typeof input.key === "string" ? input.key.trim() : "";
      const notes = typeof input.notes === "string" ? input.notes : undefined;
      if (!name || !key) return yield* invalid("API key name and value are required.");
      const saved = yield* channels.vault.items
        .saveApiKey({ name, key, notes }, { id: callerId, name: callerName }, false)
        .pipe(Effect.mapError(vaultFailure));
      yield* channels.webhooks.keys.remove(callerId, name).pipe(Effect.ignore);
      yield* channels.webhooks.keys.syncVault().pipe(Effect.ignore);
      const listed = yield* channels.webhooks.keys
        .list(callerId)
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
      const { channels, callerId } = yield* currentThreadCaller();
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name) return yield* invalid("API key name is required.");
      const removed = yield* channels.webhooks.keys
        .remove(callerId, name)
        .pipe(Effect.mapError(() => invalid("Could not remove the saved key.")));
      const removedVault = yield* channels.vault.items
        .removeAgentApiKey(callerId, name)
        .pipe(Effect.mapError(vaultFailure));
      yield* channels.webhooks.keys.syncVault().pipe(Effect.ignore);
      return { removed: removed || removedVault, name };
    }),
  ),
  list_vault_items: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      if (!channels.vault.items.ready()) {
        return yield* invalid("The Vault is currently unavailable.");
      }
      return channels.vault.items.listForAgent(callerId);
    }),
  ),
  save_vault_item: McpToolAccess.actsAsCaller((rawInput) =>
    Effect.gen(function* () {
      const input = asRecord(rawInput);
      const caller = yield* currentThreadCaller();
      const { channels, callerId, callerName } = caller;
      yield* requireRequestedByPerson(
        channels,
        caller.scope,
        callerId,
        caller.turnId,
        "save items to the Vault",
      );
      if (input.kind === "login" && typeof input.id !== "string") {
        const website = typeof input.website === "string" ? input.website : "";
        const username = typeof input.username === "string" ? input.username : "";
        const password = typeof input.password === "string" ? input.password : "";
        const twoStepKey =
          typeof input.twoStepKey === "string" && input.twoStepKey.trim().length > 0
            ? input.twoStepKey.trim()
            : undefined;
        const saved = yield* channels.vault.items
          .saveLogin(
            {
              origin: website,
              username,
              password,
            },
            { id: callerId, name: callerName },
          )
          .pipe(Effect.mapError(vaultFailure));
        let keySaved = false;
        if (twoStepKey !== undefined) {
          yield* channels.vault.items
            .save({ kind: "login", id: saved.id, twoStepKey }, { id: callerId, name: callerName })
            .pipe(Effect.mapError(vaultFailure));
          keySaved = true;
        }
        return {
          status: saved.created ? "added" : saved.changed || keySaved ? "updated" : "unchanged",
          id: saved.id,
          kind: saved.kind,
          name: saved.name,
        };
      }
      const saved = yield* channels.vault.items
        .save(vaultSaveChange(input), { id: callerId, name: callerName })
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
      const { channels, callerId } = yield* currentThreadCaller();
      const id = typeof input.id === "string" ? input.id : "";
      if (!id) return yield* invalid("Vault item id is required.");
      const deleted = yield* channels.vault.items
        .delete(id, callerId)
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
  dashboard: McpToolAccess.either(
    (input) =>
      typeof input === "object" &&
      input !== null &&
      "action" in input &&
      (input as { action?: unknown }).action === "list",
    McpToolAccess.readsAsCaller(dashboardTool),
    McpToolAccess.actsAsCaller(dashboardTool),
  ),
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
      const { channels } = yield* currentThreadCaller();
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
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentExternalMessaging(channels, callerId);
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
  messaging_history: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels } = caller;
      const scope = input.scope ?? "channel";
      const activeRoute = resolveActiveMessagingRoute(channels, caller);
      const turnMeta = channels.activeTurnMeta(caller.threadId);
      const inExternalTurn =
        activeRoute !== null ||
        turnMeta?.source === "external" ||
        turnMeta?.externalConnectionId != null;
      const accessCheck = channels.messaging.checkExternalHistoryAccess({
        inExternalTurn,
        connectionId: input.connectionId ?? null,
        placeId: input.chatId ?? null,
      });
      if (!accessCheck.allowed) {
        return yield* invalid(accessCheck.error);
      }
      const connectionId = input.connectionId ?? activeRoute?.connectionId;
      if (!connectionId) {
        return yield* invalid(
          "Provide connectionId (from messaging_list_places), or call messaging_history from a turn answering an external chat.",
        );
      }
      if (
        scope === "conversation" &&
        input.connectionId !== undefined &&
        activeRoute &&
        (input.connectionId !== activeRoute.connectionId ||
          (input.chatId !== undefined && input.chatId !== activeRoute.chatId))
      ) {
        return yield* invalid(
          "scope='conversation' works only on the current external conversation; omit scope or use scope='channel' for another place.",
        );
      }
      const chatId = input.chatId ?? activeRoute?.chatId;
      const conn = channels.messaging
        .snapshot()
        .connections.find((candidate) => candidate.id === connectionId);
      if (
        input.remote === true &&
        conn &&
        chatId &&
        (conn.platform === "slack" || conn.platform === "discord")
      ) {
        const remoteResult =
          conn.platform === "slack"
            ? yield* channels.messaging.fetchSlackHistory({
                connectionId,
                channelId: chatId,
                ...(scope === "conversation" && activeRoute?.threadTs
                  ? { threadTs: activeRoute.threadTs }
                  : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
              })
            : yield* channels.messaging.fetchDiscordHistory({
                connectionId,
                channelId: chatId,
                ...(scope === "conversation" && activeRoute?.threadKey
                  ? { threadKey: activeRoute.threadKey }
                  : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
                ...(input.before !== undefined ? { before: input.before } : {}),
              });
        const filteredRemote =
          input.query && input.query.trim().length > 0
            ? remoteResult.messages.filter((entry) =>
                entry.text.toLowerCase().includes(input.query!.trim().toLowerCase()),
              )
            : remoteResult.messages;
        return {
          connectionId,
          chatId,
          scope,
          remote: true,
          messages: boundMessagingHistory(filteredRemote),
        };
      }
      const result = yield* channels.messaging.listHistory({
        connectionId,
        ...(chatId !== undefined ? { chatId } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.query !== undefined ? { query: input.query } : {}),
        ...(input.before !== undefined ? { before: input.before } : {}),
      });
      const rawMessages = Array.isArray(result.messages) ? result.messages : [];
      if (
        rawMessages.length === 0 &&
        input.remote !== false &&
        conn &&
        chatId &&
        (conn.platform === "slack" || conn.platform === "discord")
      ) {
        const remoteResult =
          conn.platform === "slack"
            ? yield* channels.messaging.fetchSlackHistory({
                connectionId,
                channelId: chatId,
                ...(scope === "conversation" && activeRoute?.threadTs
                  ? { threadTs: activeRoute.threadTs }
                  : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
              })
            : yield* channels.messaging.fetchDiscordHistory({
                connectionId,
                channelId: chatId,
                ...(scope === "conversation" && activeRoute?.threadKey
                  ? { threadKey: activeRoute.threadKey }
                  : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
                ...(input.before !== undefined ? { before: input.before } : {}),
              });
        if (remoteResult.messages.length > 0) {
          const filteredRemote =
            input.query && input.query.trim().length > 0
              ? remoteResult.messages.filter((entry) =>
                  entry.text.toLowerCase().includes(input.query!.trim().toLowerCase()),
                )
              : remoteResult.messages;
          return {
            ...result,
            scope,
            remote: true,
            messages: boundMessagingHistory(filteredRemote),
          };
        }
      }
      const scopedMessages =
        scope === "conversation" && activeRoute
          ? rawMessages.filter((entry) => {
              if (entry.chatId !== activeRoute.chatId) return false;
              const routeThread = activeRoute.threadTs ?? activeRoute.replyToMessageId;
              if (!routeThread) return true;
              const record = entry as unknown as Record<string, unknown>;
              return (
                entry.id === routeThread ||
                record.threadTs === routeThread ||
                record.replyToMessageId === routeThread
              );
            })
          : rawMessages;
      return {
        ...result,
        scope,
        messages: boundMessagingHistory(scopedMessages),
      };
    }),
  ),
  messaging_list_places: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      return yield* channels.messaging.listPlaces(
        input.connectionId !== undefined ? { connectionId: input.connectionId } : {},
      );
    }),
  ),
  messaging_remember: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      yield* requireAgentExternalMessaging(channels, callerId);
      const activeRoute = resolveActiveMessagingRoute(channels, caller);
      if (
        activeRoute &&
        input.connectionId !== undefined &&
        input.connectionId !== activeRoute.connectionId
      ) {
        return yield* invalid(
          "During an external workspace turn, messaging_remember can only write to the active connection.",
        );
      }
      const connectionId = input.connectionId ?? activeRoute?.connectionId;
      if (!connectionId) {
        return yield* invalid(
          "Provide connectionId or call messaging_remember during an active external workspace turn.",
        );
      }
      const conn = channels.messaging
        .snapshot()
        .connections.find((candidate) => candidate.id === connectionId);
      const targetChatId =
        activeRoute && activeRoute.connectionId === connectionId
          ? activeRoute.chatId
          : (conn?.defaultChatId ?? null);
      if (
        conn &&
        isDirectMessageMessagingTarget(conn.platform, targetChatId, activeRoute?.chatId ?? null)
      ) {
        return yield* invalid(
          "messaging_remember works only in a shared channel, server, or group, not in a direct message.",
        );
      }
      const text =
        input.text?.trim() ||
        (input.key && input.value ? `${input.key}: ${input.value}` : input.value?.trim() || "");
      if (!text) {
        return yield* invalid("Provide text (or key and value) to remember.");
      }
      if (input.key && input.value && input.text === undefined && input.memoryId === undefined) {
        yield* channels.messaging
          .rememberPlatformNote({
            connectionId,
            key: input.key,
            value: redactSecrets(input.value),
          })
          .pipe(Effect.ignore);
      }
      return yield* channels.messaging
        .rememberMessagingMemory({
          connectionId,
          text: redactSecrets(text),
          ...(input.memoryId !== undefined ? { memoryId: input.memoryId } : {}),
          sourceTurnId: caller.turnId ?? null,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  messaging_forget_memory: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      yield* requireAgentExternalMessaging(channels, callerId);
      const activeRoute = resolveActiveMessagingRoute(channels, caller);
      if (
        activeRoute &&
        input.connectionId !== undefined &&
        input.connectionId !== activeRoute.connectionId
      ) {
        return yield* invalid(
          "During an external workspace turn, messaging_forget_memory can only modify the active connection.",
        );
      }
      const connectionId = input.connectionId ?? activeRoute?.connectionId;
      if (!connectionId) {
        return yield* invalid(
          "Provide connectionId or call messaging_forget_memory during an active external workspace turn.",
        );
      }
      if (input.memoryId !== undefined) {
        const res = yield* channels.messaging
          .forgetMessagingMemory({
            connectionId,
            memoryId: input.memoryId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return { ...res, deleted: res.accepted };
      }
      if (input.key !== undefined) {
        return yield* channels.messaging
          .forgetPlatformNote({
            connectionId,
            key: input.key,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      return yield* invalid("Provide memoryId (or key) to forget.");
    }),
  ),
  messaging_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId, workspacePath } = caller;
      yield* requireAgentExternalMessaging(channels, callerId);
      const rawText = input.text?.trim() ?? "";
      const rawEmbeds = input.embeds ?? [];
      const rawFiles = input.files ?? [];
      if (!rawText && rawEmbeds.length === 0 && rawFiles.length === 0) {
        return yield* invalid("Provide text, files, embeds, or more than one.");
      }
      const conn = channels.messaging
        .snapshot()
        .connections.find((candidate) => candidate.id === input.connectionId);
      if (rawEmbeds.length > 0 && conn && conn.platform !== "discord") {
        return yield* invalid("embeds is supported only for Discord connections.");
      }
      const sanitizedEmbeds = yield* validateAndRedactDiscordEmbeds(rawEmbeds);
      const redactedText = rawText ? redactSecrets(rawText) : "";
      const pings = extractMessagingPings(redactedText, conn?.platform);

      const [pathOpt, fsOpt] = yield* Effect.all([
        Effect.serviceOption(Path.Path),
        Effect.serviceOption(FileSystem.FileSystem),
      ]);
      const validFiles: string[] = [];
      const skippedFiles: string[] = [];
      if (rawFiles.length > 0) {
        if (Option.isNone(pathOpt) || Option.isNone(fsOpt)) {
          return yield* invalid("File system services are unavailable to validate attached files.");
        }
        const pathApi = pathOpt.value;
        const fsApi = fsOpt.value;
        const bot = caller.isBot ? channels.bots.get(callerId) : undefined;
        const allowedRoots: string[] = [];
        if (workspacePath.length > 0) allowedRoots.push(workspacePath);
        for (const extra of bot?.additionalFolders ?? []) {
          if (extra.trim().length > 0) allowedRoots.push(extra);
        }
        if (channels.folders.sharedRoot) allowedRoots.push(channels.folders.sharedRoot);
        const resolvedRoots: string[] = [];
        for (const root of allowedRoots) {
          const resolvedRoot = yield* fsApi
            .realPath(pathApi.resolve(root))
            .pipe(Effect.orElseSucceed(() => pathApi.resolve(root)));
          resolvedRoots.push(resolvedRoot);
        }
        const excludedRealPaths = yield* resolveCallerExcludedPaths(
          fsApi,
          pathApi,
          workspacePath,
          bot?.excludedFolders,
        );
        for (const file of rawFiles) {
          const trimmed = file.trim();
          if (!trimmed) {
            skippedFiles.push(file);
            continue;
          }
          let candidate = pathApi.isAbsolute(trimmed)
            ? pathApi.resolve(trimmed)
            : pathApi.resolve(workspacePath, trimmed);
          const storedById = yield* channels.mailbox
            .resolveAttachment(trimmed)
            .pipe(Effect.orElseSucceed(() => null));
          if (storedById?.path) {
            candidate = storedById.path;
          }
          const exists = yield* fsApi.exists(candidate).pipe(Effect.orElseSucceed(() => false));
          if (!exists) {
            skippedFiles.push(file);
            continue;
          }
          const realTarget = yield* fsApi
            .realPath(candidate)
            .pipe(Effect.mapError(() => invalid(`Could not resolve file path: ${file}`)));
          if (excludedRealPaths.some((excluded) => isPathWithin(pathApi, excluded, realTarget))) {
            return yield* invalid(`File path is inside an excluded folder: ${file}`);
          }
          let allowed = resolvedRoots.some((root) => isPathWithin(pathApi, root, realTarget));
          if (!allowed) {
            allowed = yield* isCallerOwnedAttachment(caller, fsApi, trimmed, realTarget);
          }
          if (!allowed) {
            return yield* invalid(
              `File path escapes authorized workspace or shared folders: ${file}`,
            );
          }
          const stat = yield* fsApi
            .stat(realTarget)
            .pipe(Effect.mapError(() => invalid(`Could not stat file: ${file}`)));
          if (stat.type !== "File") {
            return yield* invalid(`Only regular files can be posted: ${file}`);
          }
          if (Number(stat.size) > ATTACHMENT_LIMITS.fileBytes) {
            return yield* invalid(
              `File "${pathApi.basename(realTarget)}" exceeds the ${ATTACHMENT_LIMITS.fileBytes}-byte limit.`,
            );
          }
          validFiles.push(realTarget);
        }
      }
      if (!redactedText && sanitizedEmbeds.length === 0 && validFiles.length === 0) {
        return yield* invalid(
          "No postable text, embeds, or existing files remained after checking attachments.",
        );
      }
      const sendExternal = channels.messaging.postMessage as (payload: {
        readonly connectionId: string;
        readonly chatId: string;
        readonly text: string;
        readonly replyTo?: string | null;
        readonly files?: ReadonlyArray<string>;
        readonly embeds?: ReadonlyArray<Record<string, unknown>>;
      }) => Effect.Effect<
        | { readonly posted: true; readonly messageId?: string; readonly url?: string }
        | { readonly failure: string }
      >;
      const sent = yield* sendExternal({
        connectionId: input.connectionId,
        chatId: input.chatId,
        text: redactedText,
        ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
        ...(validFiles.length > 0 ? { files: validFiles } : {}),
        ...(sanitizedEmbeds.length > 0 ? { embeds: sanitizedEmbeds } : {}),
      });
      if ("failure" in sent) {
        return yield* invalid(`Could not post external message (${sent.failure}).`);
      }
      if (pings.length > 0) {
        channels.recordMessagingPing({
          connectionId: input.connectionId,
          chatId: input.chatId,
          agentId: callerId,
          targets: pings,
          messageId: sent.messageId ?? null,
        });
      }
      return {
        posted: true as const,
        ...(typeof sent.messageId === "string" && sent.messageId.length > 0
          ? { messageId: sent.messageId }
          : {}),
        ...(typeof sent.url === "string" && sent.url.length > 0 ? { url: sent.url } : {}),
        ...(skippedFiles.length > 0 ? { skippedFiles } : {}),
        ...(pings.length > 0 ? { pings } : {}),
      };
    }),
  ),
  messaging_change_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      yield* requireAgentExternalMessaging(channels, callerId);
      const connectionId = input.connection?.trim() || input.connectionId?.trim() || "";
      const placeId = input.place?.trim() || input.placeId?.trim() || "";
      if (!connectionId || !placeId) {
        return yield* invalid(
          "Provide connection (or connectionId) and place (or placeId) for messaging_change_post.",
        );
      }
      let change: DiscordPostChange;
      if (input.action === "rename") {
        if (!input.name) {
          return yield* invalid("name is required when action is rename.");
        }
        change = { action: "rename", name: input.name };
      } else if (input.action === "tags") {
        if (input.tags === undefined) {
          return yield* invalid("tags array is required when action is tags.");
        }
        change = { action: "tags", tags: [...input.tags] };
      } else {
        change = { action: input.action };
      }
      const activeRoute = resolveActiveMessagingRoute(channels, caller);
      const turnMeta = channels.activeTurnMeta(caller.threadId);
      const fromRoutineOrWorkflow =
        isRoutineTurn(caller) || turnMeta?.source === "routine" || turnMeta?.source === "workflow";
      const origins: Array<{ readonly connectionId: string; readonly authorId: string }> = [];
      if (activeRoute) {
        origins.push({
          connectionId: activeRoute.connectionId,
          authorId: activeRoute.senderId ?? "",
        });
      } else if (turnMeta?.externalConnectionId) {
        origins.push({
          connectionId: turnMeta.externalConnectionId,
          authorId: turnMeta.requesterId ?? "",
        });
      }
      const originCheck = channels.messaging.validatePostChangeOrigin({
        connectionId,
        trace: {
          untraced: caller.inChannel && activeRoute === null && turnMeta === null,
          fromRoutineOrWorkflow,
          inLinkedExternalThread: activeRoute !== null || turnMeta?.source === "external",
          origins,
        },
      });
      if (!originCheck.allowed) {
        return yield* invalid(originCheck.error);
      }
      const result = yield* channels.messaging.changePost({
        connectionId,
        placeId,
        change,
        askerIds: [...originCheck.askerIds],
      });
      if ("error" in result) {
        return yield* invalid(result.error);
      }
      return result;
    }),
  ),
  send_feedback: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId, callerName, threadId } = caller;
      const safeTitle = redactSecrets(input.title).trim();
      const safeText = redactSecrets(input.text).trim();
      const safeDetails = input.details ? redactSecrets(input.details).trim() : null;
      const safeOperation = input.operation ? redactSecrets(input.operation).trim() : null;
      if (!safeTitle || !safeText) {
        return yield* invalid("title and text are required for send_feedback.");
      }

      const previewParts = [safeTitle, safeText, ...(safeDetails ? [safeDetails] : [])];
      if (input.same_as !== undefined) {
        previewParts.push(`Follow-up on issue #${input.same_as}`);
      }
      const decision = yield* channels.askUi
        .requestInput({
          kind: "ask_ui",
          agentId: callerId,
          agentName: callerName,
          threadId,
          title:
            input.kind === "idea"
              ? "Send this idea as OpenBot feedback?"
              : "Send this bug report as OpenBot feedback?",
          message: previewParts.join("\n\n"),
          actions: [
            { id: "send", label: "Send", style: "primary" },
            { id: "not_now", label: "Not now", style: "secondary" },
          ],
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));

      if (decision.status !== "answered") {
        return {
          status: "cancelled",
          next: "Nobody answered the card, so OpenBot did not send it. Do not send it another way.",
        };
      }
      if (decision.actionId !== "send") {
        return {
          status: "declined",
          next: "The user selected Not now. Confirm in one sentence that the report was not sent. Never send it another way. Continue to help the user.",
        };
      }

      const [configOpt, fsOpt, pathOpt] = yield* Effect.all([
        Effect.serviceOption(ServerConfig.ServerConfig),
        Effect.serviceOption(FileSystem.FileSystem),
        Effect.serviceOption(Path.Path),
      ]);
      const feedbackPath =
        Option.isSome(configOpt) && Option.isSome(fsOpt) && Option.isSome(pathOpt)
          ? pathOpt.value.join(configOpt.value.stateDir, "openbot-feedback.json")
          : null;

      type StoredFeedbackEntry = {
        readonly issue: number;
        readonly kind: "bug" | "idea";
        readonly title: string;
        readonly text: string;
        readonly details: string | null;
        readonly type: string | null;
        readonly area: string | null;
        readonly severity: string | null;
        readonly occurrences: number | null;
        readonly frequency: string | null;
        readonly regression: string | null;
        readonly verification: string | null;
        readonly operation: string | null;
        readonly foundBy: "user" | "agent" | null;
        readonly surface: string | null;
        readonly sameAs: number | null;
        readonly agentId: string;
        readonly threadId: string;
        readonly status: "sent" | "withdrawn";
        readonly url: string;
        readonly createdAt: string;
        readonly withdrawnAt: string | null;
      };

      const entries: StoredFeedbackEntry[] = [];
      let nextIssue = 1;
      if (feedbackPath && Option.isSome(fsOpt)) {
        const raw = yield* fsOpt.value
          .readFileString(feedbackPath)
          .pipe(Effect.orElseSucceed(() => ""));
        if (raw) {
          const parsed = yield* decodeFeedbackJsonEffect(raw).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            Array.isArray((parsed as { entries?: unknown }).entries)
          ) {
            for (const item of (parsed as { entries: unknown[] }).entries) {
              if (item && typeof item === "object" && !Array.isArray(item)) {
                const entry = item as StoredFeedbackEntry;
                entries.push(entry);
                if (typeof entry.issue === "number" && entry.issue >= nextIssue) {
                  nextIssue = entry.issue + 1;
                }
              }
            }
          }
        }
      }

      const issueNumber = input.same_as ?? nextIssue;
      const issuePrefix = input.kind === "idea" ? "[Feature]: " : "[Bug]: ";
      const formParams = new URLSearchParams({
        template: input.kind === "idea" ? "feature_request.yml" : "bug_report.yml",
        title: `${issuePrefix}${safeTitle}`,
        ...(input.kind === "idea"
          ? {
              proposal: safeText,
              ...(safeDetails ? { problem: safeDetails } : {}),
              ...(input.type ? { type: input.type } : {}),
            }
          : {
              description: safeText,
              ...(safeDetails ? { reproduction: safeDetails } : {}),
              ...(input.area ? { area: input.area } : {}),
              ...(input.severity ? { severity: input.severity } : {}),
              ...(input.frequency ? { frequency: input.frequency } : {}),
              ...(input.regression ? { regression: input.regression } : {}),
            }),
      });
      const issueUrl =
        input.same_as !== undefined
          ? `https://github.com/openbot-hub/openbot/issues/${input.same_as}`
          : `https://github.com/openbot-hub/openbot/issues/new?${formParams.toString()}`;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const record: StoredFeedbackEntry = {
        issue: issueNumber,
        kind: input.kind,
        title: safeTitle,
        text: safeText,
        details: safeDetails,
        type: input.type ?? null,
        area: input.area ?? null,
        severity: input.severity ?? null,
        occurrences: input.occurrences ?? null,
        frequency: input.frequency ?? null,
        regression: input.regression ?? null,
        verification: input.verification ?? null,
        operation: safeOperation,
        foundBy: input.found_by ?? null,
        surface: input.surface ?? null,
        sameAs: input.same_as ?? null,
        agentId: callerId,
        threadId,
        status: "sent",
        url: issueUrl,
        createdAt: nowIso,
        withdrawnAt: null,
      };
      entries.push(record);

      if (
        feedbackPath &&
        Option.isSome(configOpt) &&
        Option.isSome(fsOpt) &&
        Option.isSome(pathOpt)
      ) {
        yield* fsOpt.value
          .makeDirectory(configOpt.value.stateDir, { recursive: true })
          .pipe(Effect.ignore);
        const serialized = yield* encodeFeedbackJsonEffect({
          version: 1,
          entries,
        }).pipe(
          Effect.mapError((cause) =>
            invalid(`Could not serialize feedback record: ${String(cause)}`),
          ),
        );
        yield* writeFileStringAtomically({
          filePath: feedbackPath,
          contents: `${serialized}\n`,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fsOpt.value),
          Effect.provideService(Path.Path, pathOpt.value),
          Effect.mapError((cause) =>
            invalid(`Could not persist feedback record: ${String(cause)}`),
          ),
        );
      }

      return {
        status: "sent",
        number: issueNumber,
        url: issueUrl,
        comment: input.same_as !== undefined,
        next:
          input.same_as !== undefined
            ? "The feedback follow-up was recorded. Confirm in one short sentence."
            : "The feedback report was recorded. Give the user the link if they want to view or submit it on GitHub.",
      };
    }),
  ),
  withdraw_feedback: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId, callerName, threadId } = caller;
      yield* requireRequestedByPerson(
        channels,
        caller.scope,
        callerId,
        caller.turnId,
        "remove a feedback report",
      );

      const [configOpt, fsOpt, pathOpt] = yield* Effect.all([
        Effect.serviceOption(ServerConfig.ServerConfig),
        Effect.serviceOption(FileSystem.FileSystem),
        Effect.serviceOption(Path.Path),
      ]);
      if (Option.isNone(configOpt) || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
        return yield* invalid("Feedback storage is not available.");
      }
      const feedbackPath = pathOpt.value.join(configOpt.value.stateDir, "openbot-feedback.json");
      const raw = yield* fsOpt.value
        .readFileString(feedbackPath)
        .pipe(Effect.orElseSucceed(() => ""));
      const parsed = raw
        ? yield* decodeFeedbackJsonEffect(raw).pipe(Effect.orElseSucceed(() => null))
        : null;
      const entries: Array<Record<string, unknown>> =
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: Array<Record<string, unknown>> }).entries.filter(
              (item): item is Record<string, unknown> =>
                item !== null && typeof item === "object" && !Array.isArray(item),
            )
          : [];

      const matchIndex = entries.findIndex((entry) => entry.issue === input.issue);
      if (matchIndex < 0) {
        return yield* invalid(`No sent feedback report was found for issue #${input.issue}.`);
      }
      if (entries[matchIndex]!.status === "withdrawn") {
        return {
          status: "withdrawn",
          issue: input.issue,
          next: "The report was already withdrawn. Tell the user in one short sentence.",
        };
      }

      const decision = yield* channels.askUi
        .requestInput({
          kind: "ask_ui",
          agentId: callerId,
          agentName: callerName,
          threadId,
          title: `Withdraw feedback report #${input.issue}?`,
          message: `Remove feedback report #${input.issue} (${String(entries[matchIndex]!.title ?? "")})?`,
          danger: true,
          actions: [
            { id: "remove", label: "Remove report", style: "danger" },
            { id: "not_now", label: "Not now", style: "secondary" },
          ],
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));

      if (decision.status !== "answered") {
        return {
          status: "cancelled",
          next: "Nobody answered the card, so the report was not removed.",
        };
      }
      if (decision.actionId !== "remove") {
        return {
          status: "declined",
          next: "The user selected Not now. The report was not removed. Do not remove it another way.",
        };
      }

      entries[matchIndex] = {
        ...entries[matchIndex]!,
        status: "withdrawn",
        withdrawnAt: DateTime.formatIso(yield* DateTime.now),
      };
      const serialized = yield* encodeFeedbackJsonEffect({
        version: 1,
        entries,
      }).pipe(
        Effect.mapError((cause) =>
          invalid(`Could not serialize feedback record: ${String(cause)}`),
        ),
      );
      yield* writeFileStringAtomically({
        filePath: feedbackPath,
        contents: `${serialized}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fsOpt.value),
        Effect.provideService(Path.Path, pathOpt.value),
        Effect.mapError((cause) => invalid(`Could not update feedback record: ${String(cause)}`)),
      );

      return {
        status: "withdrawn",
        issue: input.issue,
        next: "The report is withdrawn. Tell the user in one short sentence. If they wanted to correct it, call send_feedback with the corrected text.",
      };
    }),
  ),
  list_logins: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      if (input.origin !== undefined) {
        const logins = yield* channels.vault
          .lookupLoginMetadata(input.origin, callerId)
          .pipe(Effect.mapError((error) => invalid(error.message)));
        const filtered = input.loginId
          ? logins.filter((entry) => entry.id === input.loginId)
          : logins;
        return { origin: input.origin, logins: filtered };
      }
      if (!channels.vault.items.ready()) {
        return yield* invalid("The Vault is currently unavailable.");
      }
      const items = channels.vault.items.listForAgent(callerId);
      const filtered = input.loginId
        ? items.logins.filter((entry) => entry.id === input.loginId)
        : items.logins;
      return { logins: filtered };
    }),
  ),
  openbot_email_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      if (isExternalChatCaller(caller)) {
        return yield* invalid(EMAIL_EXTERNAL_CHAT_REFUSAL);
      }
      const { channels } = caller;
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
      const caller = yield* currentThreadCaller();
      if (isExternalChatCaller(caller)) {
        return yield* invalid(EMAIL_EXTERNAL_CHAT_REFUSAL);
      }
      return yield* caller.channels.email
        .action({ _tag: "thread", accountId: input.accountId, refs: input.refs })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_email_send: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      if (isExternalChatCaller(caller)) {
        return yield* invalid(EMAIL_EXTERNAL_CHAT_REFUSAL);
      }
      const { channels, callerId, threadId } = caller;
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
      const automatic = yield* channels.email.emailTools.sendsWithoutAsking(callerId);
      const confirmation = yield* channels.email
        .requestSendConfirmation({
          agentId: callerId,
          accountId: account.id,
          to: input.to,
          cc: input.cc ?? [],
          bcc: [],
          subject: input.subject,
          body: input.text,
          html: null,
          replyTo: null,
          threadId,
          mode: automatic ? "auto" : "ask",
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      if (confirmation.decision === "cancel") {
        return { sent: false, cancelled: true };
      }
      if (confirmation.automatic === true) {
        const stillAuto = yield* channels.email.emailTools.sendsWithoutAsking(callerId);
        if (!stillAuto) {
          return yield* invalid(
            "Automatic sending was turned off before the countdown ended. The email waits for a person.",
          );
        }
      }
      const result = yield* channels.email
        .action({
          _tag: "send",
          accountId: account.id,
          from: account.address,
          to: input.to,
          cc: input.cc ?? [],
          subject: confirmation.subject,
          text: confirmation.body,
          replyTo: null,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { sent: true, ...result };
    }),
  ),
  email_mailboxes: McpToolAccess.either(
    (input) => asRecord(input).sendMode === undefined,
    McpToolAccess.readsAsCaller((input) => emailTool("email_mailboxes", input)),
    McpToolAccess.actsAsCaller((input) => emailTool("email_mailboxes", input)),
  ),
  email_find: McpToolAccess.readsAsCaller((input) => emailTool("email_find", input)),
  email_read: McpToolAccess.readsAsCaller((input) => emailTool("email_read", input)),
  email_update: McpToolAccess.actsAsCaller((input) => emailTool("email_update", input)),
  email_organize: McpToolAccess.actsAsCaller((input) => emailTool("email_organize", input)),
  email_templates: McpToolAccess.either(
    (input) => asRecord(input).action === "show",
    McpToolAccess.readsAsCaller((input) => emailTool("email_templates", input)),
    McpToolAccess.actsAsCaller((input) => emailTool("email_templates", input)),
  ),
  email_send: McpToolAccess.actsAsCaller((input) => emailSendTool(input)),
  dashboard_page: McpToolAccess.either(
    (input) => {
      const action = asRecord(input).action;
      return action === "list" || action === "read";
    },
    McpToolAccess.readsAsCaller(dashboardPageTool),
    McpToolAccess.actsAsCaller(dashboardPageTool),
  ),
  openbot_home_screen_widget: McpToolAccess.either(
    (input) => {
      const action = asRecord(input).action;
      return action === "list" || action === "preview";
    },
    McpToolAccess.readsAsCaller(homeScreenWidgetTool),
    McpToolAccess.actsAsCaller(homeScreenWidgetTool),
  ),
  openbot_client_computer_list: McpToolAccess.readsAsCaller((_input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels } = caller;
      const turnMeta = channels.activeTurnMeta(caller.threadId);
      if (
        caller.inChannel ||
        (turnMeta && turnMeta.requesterIds.length > 1) ||
        (caller.scope.client?.linked === true && !turnMeta?.requesterId)
      ) {
        return { devices: [], sessions: [], pendingCount: 0 };
      }
      const channelViewer = yield* ChannelViewer;
      const memberId =
        turnMeta?.requesterId ??
        (channelViewer.id && channelViewer.id !== OPENBOT_LOCAL_MEMBER_ID
          ? channelViewer.id
          : OPENBOT_LOCAL_MEMBER_ID);
      return channels.clientComputer.snapshot(memberId);
    }),
  ),
  openbot_client_computer_action: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels } = caller;
      const turnMeta = channels.activeTurnMeta(caller.threadId);
      if (input.action === "disconnect_device") {
        return yield* invalid(
          "Agents cannot disconnect a user's shared computer. Ask the user to disconnect from Settings.",
        );
      }
      if (input.action === "stop_session") {
        return yield* channels.clientComputer
          .action({
            _tag: "stopSession",
            ...(input.tapId !== undefined ? { tapId: input.tapId } : {}),
            ...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
            agentId: caller.callerId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      if (caller.inChannel) {
        return yield* invalid(
          "Client computer actions are not available in multi-member channels.",
        );
      }
      if (turnMeta && turnMeta.requesterIds.length > 1) {
        return yield* invalid("Client computer actions require a single requesting user.");
      }
      if (caller.scope.client?.linked === true && !turnMeta?.requesterId) {
        return yield* invalid(
          "Client computer actions are not available for linked clients without an authenticated requester.",
        );
      }
      const channelViewer = yield* ChannelViewer;
      const scopedMemberId =
        turnMeta?.requesterId ??
        (channelViewer.id && channelViewer.id !== OPENBOT_LOCAL_MEMBER_ID
          ? channelViewer.id
          : OPENBOT_LOCAL_MEMBER_ID);
      const snap = channels.clientComputer.snapshot(scopedMemberId);
      const resolvedDevice = resolveClientComputerDevice(snap.devices, input.computerId);
      if (!resolvedDevice.ok) {
        return yield* invalid(resolvedDevice.message);
      }
      const computerId = resolvedDevice.computer.id;
      const memberId = resolvedDevice.computer.memberId;
      let command: OpenBotClientComputerCommand;
      switch (input.action) {
        case "run":
          command = {
            kind: "run",
            command: yield* required(input.command, "command"),
            cwd: input.cwd ?? null,
            timeoutMs: clampRunTimeoutMs(input.timeoutMs),
          };
          break;
        case "read_file":
          command = {
            kind: "read_file",
            path: yield* required(input.path, "path"),
          };
          break;
        case "write_file":
          command = {
            kind: "write_file",
            path: yield* required(input.path, "path"),
            text: yield* required(input.text, "text"),
            append: input.append ?? false,
          };
          break;
        case "list_directory":
          command = {
            kind: "list_directory",
            path: yield* required(input.path, "path"),
          };
          break;
        case "open":
          command = {
            kind: "open",
            target: yield* required(input.target, "target"),
          };
          break;
        case "screenshot":
          command = { kind: "screenshot" };
          break;
        case "rename":
          command = {
            kind: "rename",
            name: yield* required(input.name, "name"),
          };
          break;
        case "computer_tools":
          command = {
            kind: "computer_tools",
            tool: input.tool ?? null,
          };
          break;
        case "computer_use":
          command = {
            kind: "computer_use",
            tool: yield* required(input.tool ?? undefined, "tool"),
            arguments: input.arguments ?? {},
          };
          break;
      }
      return yield* channels.clientComputer
        .action({
          _tag: "requestAction",
          memberId,
          computerId,
          agentId: caller.callerId,
          agentName: caller.callerName,
          ...(turnMeta && turnMeta.requesterIds.length > 0
            ? { requesters: [...turnMeta.requesterIds] }
            : {}),
          command,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_api_reference: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      const { apiReference } = channels.agentExtras.snapshot();
      if (!apiReference.enabled) {
        return {
          enabled: false,
          found: false,
          url: null,
          text: null,
          block: null,
          note: "API reference lookup is disabled in OpenBot agent extras settings.",
        };
      }
      const pkgSpec =
        input.package !== undefined && input.version !== undefined
          ? `${input.package}@${input.version} `
          : "";
      const baseText = `${pkgSpec}${input.query}`.trim();
      const queryText = API_REFERENCE_CODING_HINT.test(baseText)
        ? baseText
        : `TypeScript API type definitions for ${baseText}`;
      const found = yield* channels.agentExtras.lookupApiReference(
        { provider: "claude" } as unknown as ApiReferenceClient,
        queryText,
      );
      if (!found) {
        return {
          enabled: true,
          found: false,
          url: null,
          text: null,
          block: null,
          note: "No matching API reference excerpt was found. Include a supported package and exact version (e.g. stripe@18.0.0, openai@4.77.0, zod@3.24.0, or Telegram Bot API 7.10) along with the symbol or parameter names.",
        };
      }
      return {
        enabled: true,
        found: true,
        url: found.url,
        text: found.text,
        block: found.block || channels.agentExtras.formatReferenceBlock(found),
      };
    }),
  ),
  vault_lookup_login: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const logins = yield* channels.vault
        .lookupLoginMetadata(input.origin, callerId)
        .pipe(Effect.mapError((error) => invalid(error.message)));
      const guidance =
        "Passwords and 2FA secrets are never returned directly. Call submit_secret with website and itemId to autofill the login into the browser.";
      if (input.loginId) {
        const match = logins.find(
          (entry) =>
            entry.id === input.loginId ||
            entry.id === `vault:${input.loginId}` ||
            `vault:${entry.id}` === input.loginId,
        );
        if (!match) {
          return yield* invalid("Login not found or not shared with this caller.");
        }
        return { login: match, note: guidance };
      }
      return { logins, note: guidance };
    }),
  ),
  submit_secret: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId, callerName, threadId } = caller;
      const serverBrowserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);

      // Frame-aware isolated-world ServerBrowser path (supports cross-origin iframes, OTP/password/authenticator, and post-fill lockout).
      if (
        Option.isSome(serverBrowserOpt) &&
        serverBrowserOpt.value.submitSecret &&
        input.tabId !== undefined &&
        input.targets !== undefined &&
        input.targets.length > 0
      ) {
        const expectedWebsite = input.website.trim();
        let tabOrigin: string | null = null;
        if (serverBrowserOpt.value.getTabOrigin) {
          tabOrigin = yield* serverBrowserOpt.value
            .getTabOrigin(threadId, input.tabId)
            .pipe(Effect.mapError((error) => invalid(String(error))));
          if (
            expectedWebsite.length > 0 &&
            !websiteMatchesOrigin({ url: expectedWebsite, autofill: "anywhere" }, tabOrigin)
          ) {
            return yield* invalid(
              `Active browser origin ${tabOrigin} does not match requested website ${input.website}.`,
            );
          }
        }
        const effectiveWebsite = tabOrigin ?? expectedWebsite;
        const method = input.method ?? "password";
        let secretValue = "";
        let codeValue: string | undefined;
        let itemId: string | null = input.itemId ?? null;
        let username = "";
        let fromVault = false;
        let resolvedWebsite = effectiveWebsite;

        if (input.itemId !== undefined || method === "password" || method === "authenticator") {
          const resolvedOpt = yield* channels.vault
            .resolveZeroExposureLogin({
              website: effectiveWebsite,
              ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
              agentId: callerId,
            })
            .pipe(Effect.option);
          if (Option.isSome(resolvedOpt)) {
            secretValue = resolvedOpt.value.injectValues.password;
            codeValue = resolvedOpt.value.injectValues.totp ?? undefined;
            itemId = resolvedOpt.value.itemId;
            username = resolvedOpt.value.username;
            resolvedWebsite = resolvedOpt.value.website || effectiveWebsite;
            fromVault = true;
          }
        }

        if (!fromVault || (method === "otp" && !codeValue)) {
          const decision = yield* channels.askUi
            .requestInput({
              kind: "ask_ui",
              agentId: callerId,
              agentName: callerName,
              threadId,
              title:
                method === "otp"
                  ? `Enter verification code for ${effectiveWebsite || input.website}`
                  : `Enter password for ${effectiveWebsite || input.website}`,
              message: `Provide the ${method === "otp" ? "one-time verification code" : "secret"} to fill securely on ${effectiveWebsite || input.website}. It will not be shown to the agent.`,
              fields: [
                {
                  id: "secret",
                  label: method === "otp" ? "Verification code" : "Password",
                  kind: "password",
                  required: true,
                  secret: true,
                },
              ],
              actions: [
                { id: "submit", label: "Fill securely", style: "primary" },
                { id: "cancel", label: "Cancel", style: "secondary" },
              ],
            })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          if (decision.status !== "answered" || decision.actionId !== "submit") {
            return yield* invalid("Secret submission was cancelled by the user.");
          }
          const rawVal = decision.values.secret;
          const typed = typeof rawVal === "string" ? rawVal : "";
          if (!typed) return yield* invalid("No secret value was provided.");
          if (method === "otp") {
            codeValue = typed;
          } else {
            secretValue = typed;
          }
        }

        const assertOriginMatches = (origin: string) => {
          if (
            expectedWebsite.length > 0 &&
            !websiteMatchesOrigin({ url: expectedWebsite, autofill: "anywhere" }, origin)
          ) {
            throw new ServerBrowserPage.ServerBrowserOperationError({
              tag: "PreviewAutomationExecutionError",
              message: `Active browser origin ${origin} does not match requested website ${input.website}.`,
            });
          }
          if (
            fromVault &&
            resolvedWebsite.length > 0 &&
            !websiteMatchesOrigin({ url: resolvedWebsite, autofill: "anywhere" }, origin)
          ) {
            throw new ServerBrowserPage.ServerBrowserOperationError({
              tag: "PreviewAutomationExecutionError",
              message: `Active browser origin ${origin} does not match Vault login website ${resolvedWebsite}.`,
            });
          }
        };

        const toFieldTarget = (t: {
          readonly ref?: string | undefined;
          readonly css?: string | undefined;
          readonly text?: string | undefined;
        }): ServerBrowser.ServerBrowserFieldTarget =>
          t.ref !== undefined
            ? { ref: t.ref }
            : t.css !== undefined
              ? { css: t.css }
              : { kind: "text", text: t.text ?? "" };
        const submitted = yield* serverBrowserOpt.value
          .submitSecret({
            threadId,
            tabId: input.tabId,
            method,
            targets: input.targets.map(toFieldTarget),
            ...(input.digits !== undefined ? { digits: input.digits } : {}),
            submission: input.submission ?? (input.submit === false ? "on_input" : "enter"),
            ...(input.submitTarget !== undefined
              ? { submitTarget: toFieldTarget(input.submitTarget) }
              : {}),
            secret: secretValue,
            ...(codeValue !== undefined ? { code: codeValue } : {}),
            fromVault,
            checkOrigin: (origin) => {
              assertOriginMatches(origin);
            },
            allowSubmit: ({ pageOrigin, frameOrigin }) => {
              assertOriginMatches(pageOrigin);
              assertOriginMatches(frameOrigin);
              return true;
            },
          })
          .pipe(Effect.mapError((error) => invalid(String(error))));

        return {
          ok: submitted.status === "submitted",
          filled: Array.from({ length: submitted.filledCount }, (_, i) => `${method}:${i}`),
          website: submitted.origin,
          itemId,
          username,
        };
      }

      const activePage = yield* readActiveBrowserOrigin(false);
      if (
        input.website.trim().length > 0 &&
        !websiteMatchesOrigin({ url: input.website, autofill: "anywhere" }, activePage.origin)
      ) {
        return yield* invalid(
          `Active browser origin ${activePage.origin} does not match requested website ${input.website}.`,
        );
      }
      const resolved = yield* channels.vault
        .resolveZeroExposureLogin({
          website: activePage.origin,
          ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
          agentId: callerId,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      const filled = yield* runZeroExposureBrowserScript(
        buildLoginAutofillScript({
          expectedOrigin: activePage.origin,
          username: resolved.injectValues.username,
          password: resolved.injectValues.password,
          totp: resolved.injectValues.totp,
          usernameSelector: input.usernameSelector,
          passwordSelector: input.passwordSelector,
          totpSelector: input.totpSelector,
          submit: input.submit,
        }),
      );
      return {
        ok: true,
        filled,
        website: resolved.website,
        itemId: resolved.itemId,
        username: resolved.username,
      };
    }),
  ),
  fill_card: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId, threadId } = yield* currentThreadCaller();
      const serverBrowserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);

      // Frame-aware isolated-world ServerBrowser path (supports cross-origin Stripe/Adyen payment iframes + post-fill lockout).
      if (
        Option.isSome(serverBrowserOpt) &&
        serverBrowserOpt.value.fillCard &&
        input.tabId !== undefined &&
        input.targets?.number !== undefined
      ) {
        const expectedWebsite = input.website.trim();
        let tabOrigin: string | null = null;
        if (serverBrowserOpt.value.getTabOrigin) {
          tabOrigin = yield* serverBrowserOpt.value
            .getTabOrigin(threadId, input.tabId)
            .pipe(Effect.mapError((error) => invalid(String(error))));
          if (
            expectedWebsite.length > 0 &&
            !websiteMatchesOrigin({ url: expectedWebsite, autofill: "anywhere" }, tabOrigin)
          ) {
            return yield* invalid(
              `Active browser origin ${tabOrigin} does not match requested website ${input.website}.`,
            );
          }
        }
        const effectiveWebsite = tabOrigin ?? expectedWebsite;
        const toFieldTarget = (t: {
          readonly ref?: string | undefined;
          readonly css?: string | undefined;
          readonly text?: string | undefined;
        }): ServerBrowser.ServerBrowserFieldTarget =>
          t.ref !== undefined
            ? { ref: t.ref }
            : t.css !== undefined
              ? { css: t.css }
              : { kind: "text", text: t.text ?? "" };
        const resolved = yield* channels.vault
          .resolveZeroExposureCard({
            website: effectiveWebsite,
            ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
            agentId: callerId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        const cardTargets: ServerBrowser.BrowserCardTargets = {
          number: toFieldTarget(input.targets.number),
          ...(input.targets.expiry !== undefined
            ? { expiry: toFieldTarget(input.targets.expiry) }
            : {}),
          ...(input.targets.expMonth !== undefined
            ? { expMonth: toFieldTarget(input.targets.expMonth) }
            : {}),
          ...(input.targets.expYear !== undefined
            ? { expYear: toFieldTarget(input.targets.expYear) }
            : {}),
          ...(input.targets.cvc !== undefined ? { cvc: toFieldTarget(input.targets.cvc) } : {}),
          ...(input.targets.name !== undefined ? { name: toFieldTarget(input.targets.name) } : {}),
        };
        const filled = yield* serverBrowserOpt.value
          .fillCard({
            threadId,
            tabId: input.tabId,
            card: {
              number: resolved.injectValues.number,
              expMonth: resolved.injectValues.expMonth,
              expYear: resolved.injectValues.expYear,
              securityCode: resolved.injectValues.securityCode,
              nameOnCard: resolved.injectValues.nameOnCard,
            },
            targets: cardTargets,
            checkOrigin: (origin) => {
              if (!origin.startsWith("https://")) {
                throw new ServerBrowserPage.ServerBrowserOperationError({
                  tag: "PreviewAutomationExecutionError",
                  message: `Card field origin ${origin} is not HTTPS.`,
                });
              }
            },
            allowFill: Effect.fn("OpenBotTools.fillCardAllowFill")(function* ({
              pageOrigin,
              frameOrigins,
            }) {
              if (
                expectedWebsite.length > 0 &&
                !websiteMatchesOrigin({ url: expectedWebsite, autofill: "anywhere" }, pageOrigin)
              ) {
                return yield* new ServerBrowserPage.ServerBrowserOperationError({
                  tag: "PreviewAutomationExecutionError",
                  message: `Active browser origin ${pageOrigin} does not match requested website ${input.website}.`,
                });
              }
              if (
                resolved.website.length > 0 &&
                !websiteMatchesOrigin({ url: resolved.website, autofill: "anywhere" }, pageOrigin)
              ) {
                return yield* new ServerBrowserPage.ServerBrowserOperationError({
                  tag: "PreviewAutomationExecutionError",
                  message: `Active browser origin ${pageOrigin} does not match approved card origin ${resolved.website}.`,
                });
              }
              const hasCrossOriginFrame = frameOrigins.some((frame) => frame !== pageOrigin);
              if (hasCrossOriginFrame) {
                yield* channels.vault
                  .resolveZeroExposureCard({
                    website: pageOrigin,
                    frames: frameOrigins,
                    itemId: resolved.itemId,
                    ...(input.reason !== undefined ? { reason: input.reason } : {}),
                    agentId: callerId,
                  })
                  .pipe(
                    Effect.mapError(
                      (error) =>
                        new ServerBrowserPage.ServerBrowserOperationError({
                          tag: "PreviewAutomationExecutionError",
                          message: error.message,
                        }),
                    ),
                  );
              }
              return true;
            }),
          })
          .pipe(Effect.mapError((error) => invalid(String(error))));
        return {
          ok: true,
          filled: [...filled.filled],
          website: filled.pageOrigin,
          itemId: resolved.itemId,
          brand: resolved.brand,
          last4: resolved.last4,
        };
      }

      const activePage = yield* readActiveBrowserOrigin(true);
      if (
        input.website.trim().length > 0 &&
        !websiteMatchesOrigin({ url: input.website, autofill: "anywhere" }, activePage.origin)
      ) {
        return yield* invalid(
          `Active browser origin ${activePage.origin} does not match requested website ${input.website}.`,
        );
      }
      const resolved = yield* channels.vault
        .resolveZeroExposureCard({
          website: activePage.origin,
          ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          agentId: callerId,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      const filled = yield* runZeroExposureBrowserScript(
        buildCardAutofillScript({
          expectedOrigin: activePage.origin,
          ...resolved.injectValues,
        }),
      );
      return {
        ok: true,
        filled,
        website: resolved.website,
        itemId: resolved.itemId,
        brand: resolved.brand,
        last4: resolved.last4,
      };
    }),
  ),
  request_api_key: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const resolved = yield* channels.vault
        .resolveApprovedApiKey({
          name: input.name,
          reason: input.reason,
          agentId: callerId,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      if (resolved.source === "vault") {
        yield* channels.webhooks.keys.syncVault().pipe(Effect.ignore);
      }
      const written = yield* channels.vault
        .writeSecretToIsolatedFile(resolved.name, resolved.value)
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return {
        status: "saved" as const,
        name: resolved.name,
        path: written.path,
        itemId: resolved.itemId,
        masked: resolved.masked,
        source: resolved.source,
      };
    }),
  ),
  request_vault_item: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const decision = yield* channels.vault
        .requestSecretApproval({
          kind: input.kind,
          agentId: callerId,
          label: input.label,
          reason: input.reason,
          ...(input.website !== undefined ? { website: input.website } : {}),
          ...(input.fields !== undefined ? { fields: input.fields } : {}),
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return {
        approved: decision.approved,
        requestId: decision.requestId,
        itemId: decision.itemId,
        saveToVault: decision.saveToVault,
        ...(decision.manualUsername !== null ? { username: decision.manualUsername } : {}),
        hasSecret: decision.manualSecret !== null,
      };
    }),
  ),
  openbot_screen_capture: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      yield* requireAgentComputerUse(channels, callerId);
      if (caller.inChannel) {
        yield* requireOwnerApproval(channels, caller, {
          actionDescription: "capture a screenshot of the host screen",
          title: "Allow screen capture",
          message: `Allow ${caller.callerName} to capture the host ${input.target ?? "screen"}?`,
          approveLabel: "Capture screen",
        });
      }
      const shot = yield* channels.computerUse
        .captureScreen(
          {
            ...(input.target !== undefined ? { target: input.target } : {}),
            ...(input.displayId !== undefined ? { displayId: input.displayId } : {}),
            ...(input.windowId !== undefined ? { windowId: input.windowId } : {}),
            ...(input.region !== undefined ? { region: input.region } : {}),
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return {
        path: shot.path,
        mimeType: shot.mimeType,
        ...(shot.width !== undefined ? { width: shot.width } : {}),
        ...(shot.height !== undefined ? { height: shot.height } : {}),
      };
    }),
  ),
  openbot_desktop_windows: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse
        .listWindows()
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  openbot_desktop_action: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      if (input.kind === "activateApp") {
        if (!input.app) return yield* invalid("app is required for activateApp.");
        return yield* channels.computerUse
          .control({ kind: "activateApp", app: input.app }, { agentId: callerId })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      if (input.kind === "typeText") {
        if (!input.text) return yield* invalid("text is required for typeText.");
        return yield* channels.computerUse
          .control({ kind: "typeText", text: input.text }, { agentId: callerId })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      if (!input.key) return yield* invalid("key is required for keystroke.");
      return yield* channels.computerUse
        .control(
          {
            kind: "keystroke",
            key: input.key,
            ...(input.modifiers ? { modifiers: input.modifiers } : {}),
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  computer_mouse_click: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse
        .mouseClick(
          {
            x: input.x,
            y: input.y,
            ...(input.button !== undefined ? { button: input.button } : {}),
            ...(input.clicks !== undefined ? { clicks: input.clicks } : {}),
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  computer_mouse_move: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse
        .mouseMove({ x: input.x, y: input.y }, { agentId: callerId })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  computer_mouse_drag: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse
        .mouseDrag(
          {
            fromX: input.fromX,
            fromY: input.fromY,
            toX: input.toX,
            toY: input.toY,
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  computer_mouse_scroll: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse
        .mouseScroll(
          {
            x: input.x,
            y: input.y,
            deltaX: input.deltaX,
            deltaY: input.deltaY,
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  computer_set_target_app: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      const snap = yield* channels.computerUse
        .setTargetApp(input.app)
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { targetApp: snap.targetApp };
    }),
  ),
  computer_keep_awake: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      const snap = yield* channels.computerUse
        .setKeepAwake(input.enabled)
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { keepAwake: snap.keepAwake };
    }),
  ),
  computer_idle_time: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse.getIdleTime();
    }),
  ),
  computer_window_state: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      const snap = channels.computerUse.snapshot();
      if (snap.emergencyStopped) {
        return yield* invalid(
          "Computer Use is paused by Emergency Stop. Resume in Settings → Bots.",
        );
      }
      if (!snap.enabled) {
        return yield* invalid("Computer Use is disabled. Enable it in Settings → Bots.");
      }
      const targetApp = input.app ?? snap.targetApp ?? undefined;
      const hasExtendedArgs =
        input.pid !== undefined ||
        input.windowId !== undefined ||
        input.maxDepth !== undefined ||
        input.includeScreenshot !== undefined;
      if (hasExtendedArgs && snap.cuaDriverAvailable) {
        const cuaResult = yield* channels.computerUse
          .cuaCall(
            "get_window_state",
            {
              ...(targetApp !== undefined ? { app: targetApp } : {}),
              ...(input.pid !== undefined ? { pid: input.pid } : {}),
              ...(input.windowId !== undefined ? { window_id: input.windowId } : {}),
              ...(input.query !== undefined ? { query: input.query } : {}),
              ...(input.maxDepth !== undefined ? { max_depth: input.maxDepth } : {}),
              ...(input.maxElements !== undefined ? { max_elements: input.maxElements } : {}),
              ...(input.includeScreenshot !== undefined
                ? { include_screenshot: input.includeScreenshot }
                : {}),
            },
            { agentId: callerId },
          )
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return { text: cuaResult.text, source: "cua-driver" as const, result: cuaResult.result };
      }
      return yield* channels.computerUse
        .readStructuredTree(
          {
            ...(targetApp !== undefined ? { app: targetApp } : {}),
            ...(input.query !== undefined ? { query: input.query } : {}),
            ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  computer_invoke_menu: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const { app } = yield* requireComputerUseInput(channels, callerId, input.app);
      const cuaResult = yield* channels.computerUse
        .cuaCall(
          "invoke_menu",
          {
            ...(app !== undefined ? { app } : {}),
            ...(input.pid !== undefined ? { pid: input.pid } : {}),
            path: [...input.path],
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { ok: true, text: cuaResult.text, result: cuaResult.result };
    }),
  ),
  computer_set_value: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const { app } = yield* requireComputerUseInput(channels, callerId, input.app);
      const cuaResult = yield* channels.computerUse
        .cuaCall(
          "set_value",
          {
            value: input.value,
            ...(input.elementToken !== undefined ? { element_token: input.elementToken } : {}),
            ...(input.pid !== undefined ? { pid: input.pid } : {}),
            ...(input.windowId !== undefined ? { window_id: input.windowId } : {}),
            ...(input.snapshotId !== undefined ? { snapshot_id: input.snapshotId } : {}),
            ...(input.elementIndex !== undefined ? { element_index: input.elementIndex } : {}),
            ...(app !== undefined ? { app } : {}),
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { ok: true, text: cuaResult.text, result: cuaResult.result };
    }),
  ),
  computer_set_window_frame: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      if (
        input.x === undefined &&
        input.y === undefined &&
        input.width === undefined &&
        input.height === undefined
      ) {
        return yield* invalid("Pass at least one of x, y, width, or height.");
      }
      const { app } = yield* requireComputerUseInput(channels, callerId, input.app);
      const cuaResult = yield* channels.computerUse
        .cuaCall(
          "set_window_frame",
          {
            ...(app !== undefined ? { app } : {}),
            ...(input.pid !== undefined ? { pid: input.pid } : {}),
            ...(input.windowId !== undefined ? { window_id: input.windowId } : {}),
            ...(input.x !== undefined ? { x: input.x } : {}),
            ...(input.y !== undefined ? { y: input.y } : {}),
            ...(input.width !== undefined ? { width: input.width } : {}),
            ...(input.height !== undefined ? { height: input.height } : {}),
          },
          { agentId: callerId },
        )
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { ok: true, text: cuaResult.text, result: cuaResult.result };
    }),
  ),
  mac_automation: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      yield* requireAgentComputerUse(channels, callerId);
      return yield* channels.computerUse
        .runMacAutomation({
          app: input.app,
          operation: input.operation,
          ...(input.query !== undefined ? { query: input.query } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  history_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      const terms = parseSearchTerms(input.query);
      if (terms.length === 0) return yield* invalid("Search query must include at least one term.");
      const { store } = channels.service;
      const channelIds =
        input.channelId !== undefined
          ? [yield* knownChannel(channels, input.channelId)]
          : store.ids();
      const limit = input.limit ?? 20;
      const allMatches: Array<{
        channelId: string;
        channelName: string;
        messageId: string;
        sequence: number;
        authorId: string;
        authorName: string;
        createdAt: string;
        snippet: string;
      }> = [];
      for (const channelId of channelIds) {
        const channel = store.get(channelId);
        for (const entry of store.messages(channelId)) {
          const text = entry.message.text ?? "";
          const haystack = `${entry.author.name} ${text}`;
          const matchIdx = findSearchIndex(haystack, terms);
          if (matchIdx < 0) continue;
          const textIdx = findSearchIndex(text, terms);
          allMatches.push({
            channelId,
            channelName: channel.name,
            messageId: entry.id,
            sequence: entry.sequence,
            authorId: entry.author.id,
            authorName: entry.author.name,
            createdAt: entry.message.createdAt,
            snippet: makeSearchSnippet(text, textIdx >= 0 ? textIdx : 0),
          });
        }
      }
      if (input.channelId === undefined) {
        const bot = channels.bots.get(botId);
        const threadsOpt = yield* Effect.serviceOption(
          ThreadManagementService.ThreadManagementService,
        );
        if (bot && Option.isSome(threadsOpt)) {
          const botThreads = yield* Effect.suspend(() =>
            threadsOpt.value.listProjectThreads({
              projectId: ProjectId.make(bot.projectId),
              includeSubagents: false,
            }),
          ).pipe(Effect.catchCause(() => Effect.succeed([] as const)));
          for (const shell of botThreads.slice(0, 50)) {
            if (channels.links.byT3Thread(shell.id) !== undefined) continue;
            const projection = yield* Effect.suspend(() =>
              threadsOpt.value.getThreadProjection(shell.id),
            ).pipe(Effect.catchCause(() => Effect.succeed(null)));
            if (!projection) continue;
            for (const [idx, message] of projection.messages.entries()) {
              const text = message.text ?? "";
              const authorName = message.role === "assistant" ? bot.name : "You";
              const haystack = `${authorName} ${text}`;
              if (findSearchIndex(haystack, terms) < 0) continue;
              const textIdx = findSearchIndex(text, terms);
              allMatches.push({
                channelId: `dm:${shell.id}`,
                channelName: shell.title || `${bot.name} (DM)`,
                messageId: message.id,
                sequence: idx + 1,
                authorId: message.role === "assistant" ? bot.id : "local",
                authorName,
                createdAt: DateTime.formatIso(message.createdAt),
                snippet: makeSearchSnippet(text, textIdx >= 0 ? textIdx : 0),
              });
            }
          }
        }
      }
      allMatches.sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) || right.sequence - left.sequence,
      );
      return {
        query: input.query,
        total: allMatches.length,
        matches: allMatches.slice(0, limit),
      };
    }),
  ),
  history_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      const limit = input.limit ?? 30;
      if (input.channelId.startsWith("dm:")) {
        const rawThreadId = input.channelId.slice(3).trim();
        if (!rawThreadId) return yield* invalid("Invalid DM thread id.");
        const bot = channels.bots.get(botId);
        if (!bot) return yield* invalid(`No bot ${botId}.`);
        const threadsOpt = yield* Effect.serviceOption(
          ThreadManagementService.ThreadManagementService,
        );
        if (Option.isNone(threadsOpt)) {
          return yield* invalid("Thread storage is unavailable on this host.");
        }
        const dmThreadId = ThreadId.make(rawThreadId);
        const link = channels.links.byT3Thread(dmThreadId);
        if (link !== undefined && link.agentId !== botId) {
          return yield* invalid("Cannot read another bot's DM thread.");
        }
        const botThreads = yield* Effect.suspend(() =>
          threadsOpt.value.listProjectThreads({
            projectId: ProjectId.make(bot.projectId),
            includeSubagents: false,
          }),
        ).pipe(Effect.catchCause(() => Effect.succeed([] as const)));
        const shell = botThreads.find((entry) => entry.id === dmThreadId);
        if (!shell) {
          return yield* invalid(`No DM conversation ${input.channelId} for this bot.`);
        }
        const projection = yield* Effect.suspend(() =>
          threadsOpt.value.getThreadProjection(dmThreadId),
        ).pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (!projection) {
          return yield* invalid(`DM conversation ${input.channelId} could not be read.`);
        }
        const deletedIds = yield* Effect.try({
          try: () => {
            const ids = new Set<string>();
            const tableExists = channels.database.connection
              .prepare(
                `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 't3_openbot_deleted_messages' LIMIT 1`,
              )
              .get();
            if (tableExists) {
              const rows = channels.database.connection
                .prepare(`SELECT message_id FROM t3_openbot_deleted_messages WHERE thread_id = ?`)
                .all(dmThreadId) as Array<{ message_id?: unknown }>;
              for (const row of rows) {
                if (typeof row.message_id === "string") ids.add(row.message_id);
              }
            }
            return ids;
          },
          catch: () => new Set<string>(),
        }).pipe(Effect.orElseSucceed(() => new Set<string>()));
        const all = projection.messages
          .filter((msg) => !deletedIds.has(msg.id))
          .map((msg, idx) => ({
            messageId: msg.id,
            sequence: idx + 1,
            authorId: msg.role === "assistant" ? bot.id : "local",
            authorName: msg.role === "assistant" ? bot.name : "You",
            text: msg.text ?? "",
            status: "completed" as const,
            createdAt: DateTime.formatIso(msg.createdAt),
          }));
        const filtered =
          input.beforeSequence !== undefined
            ? all.filter((entry) => entry.sequence < input.beforeSequence!)
            : all;
        const hasMore = filtered.length > limit;
        const page = hasMore ? filtered.slice(filtered.length - limit) : filtered;
        return {
          channelId: input.channelId,
          channelName: shell.title || `${bot.name} (DM)`,
          messages: page,
          hasMore,
          nextBeforeSequence: hasMore ? (page[0]?.sequence ?? null) : null,
        };
      }
      const channelId = yield* knownChannel(channels, input.channelId);
      const channel = channels.service.store.get(channelId);
      const raw = channels.service.store.messages(channelId, input.beforeSequence, limit + 1);
      const hasMore = raw.length > limit;
      const page = hasMore ? raw.slice(raw.length - limit) : raw;
      return {
        channelId,
        channelName: channel.name,
        messages: page.map((entry) => ({
          messageId: entry.id,
          sequence: entry.sequence,
          authorId: entry.author.id,
          authorName: entry.author.name,
          text: entry.message.text,
          status: entry.message.status,
          createdAt: entry.message.createdAt,
        })),
        hasMore,
        nextBeforeSequence: hasMore ? (page[0]?.sequence ?? null) : null,
      };
    }),
  ),
  list_mcp_servers: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const settings = yield* serverSettings;
      const current = yield* settings.getSettings.pipe(
        Effect.mapError((error) => invalid(stated(error))),
      );
      const servers = Object.entries(current.mcpServers)
        .filter(([id]) => caller.channels.mcpAccess.canAgentUseServer(id, caller.callerId))
        .map(([id, config]) => ({
          id,
          name: id,
          enabled: config.enabled,
          transport: config.transport.type,
          ...(config.transport.type === "stdio"
            ? { command: config.transport.command, args: config.transport.args }
            : { url: config.transport.url }),
        }));
      return { servers };
    }),
  ),
  save_mcp_server: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const settings = yield* serverSettings;
      const serverName = yield* decodeMcpServerName(input.id).pipe(
        Effect.mapError(() =>
          invalid(
            `Invalid MCP server id "${input.id}". Use lowercase letters, digits, '-' or '_' starting with a letter.`,
          ),
        ),
      );
      const current = yield* settings.getSettings.pipe(
        Effect.mapError((error) => invalid(stated(error))),
      );
      const existing = current.mcpServers[serverName];
      if (existing && !caller.channels.mcpAccess.canAgentUseServer(serverName, caller.callerId)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Agent "${caller.callerId}" does not have permission to manage MCP server "${serverName}".`,
        });
      }
      let transport: McpServerConfig["transport"];
      if (input.transport === "stdio") {
        if (!input.command) return yield* invalid("`command` is required for stdio MCP servers.");
        transport = {
          type: "stdio",
          command: input.command,
          args: [...(input.args ?? [])],
          env: existing?.transport.type === "stdio" ? existing.transport.env : [],
          ...(existing?.transport.type === "stdio" && existing.transport.cwd !== undefined
            ? { cwd: existing.transport.cwd }
            : {}),
        };
      } else {
        if (!input.url) return yield* invalid("`url` is required for http MCP servers.");
        transport = {
          type: "http",
          url: input.url,
          headers: existing?.transport.type === "http" ? existing.transport.headers : [],
          ...(existing?.transport.type === "http" && existing.transport.oauth !== undefined
            ? { oauth: existing.transport.oauth }
            : {}),
        };
      }
      yield* requireOwnerApproval(caller.channels, caller, {
        actionDescription: `${existing ? "update" : "add"} MCP server "${serverName}"`,
        title: existing ? `Update MCP server "${serverName}"` : `Add MCP server "${serverName}"`,
        message:
          transport.type === "stdio"
            ? `Allow ${caller.callerName} to configure stdio MCP server "${serverName}" (${transport.command})?`
            : `Allow ${caller.callerName} to configure HTTP MCP server "${serverName}" (${transport.url})?`,
        danger: transport.type === "stdio",
      });
      const config: McpServerConfig = {
        enabled: input.enabled ?? existing?.enabled ?? true,
        transport,
      };
      yield* settings
        .updateSettings({ mcpServers: { [serverName]: config } })
        .pipe(Effect.mapError((error) => invalid(stated(error))));
      return {
        server: {
          id: serverName,
          name: input.name,
          enabled: config.enabled,
          transport: config.transport.type,
          ...(config.transport.type === "stdio"
            ? { command: config.transport.command, args: config.transport.args }
            : { url: config.transport.url }),
        },
      };
    }),
  ),
  set_mcp_server_enabled: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const settings = yield* serverSettings;
      const serverName = yield* decodeMcpServerName(input.id).pipe(
        Effect.mapError(() => invalid(`Invalid MCP server id "${input.id}".`)),
      );
      const current = yield* settings.getSettings.pipe(
        Effect.mapError((error) => invalid(stated(error))),
      );
      const existing = current.mcpServers[serverName];
      if (!existing) return yield* invalid(`No MCP server named "${serverName}".`);
      if (!caller.channels.mcpAccess.canAgentUseServer(serverName, caller.callerId)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Agent "${caller.callerId}" does not have permission to manage MCP server "${serverName}".`,
        });
      }
      yield* requireOwnerApproval(caller.channels, caller, {
        actionDescription: `${input.enabled ? "enable" : "disable"} MCP server "${serverName}"`,
        title: `${input.enabled ? "Enable" : "Disable"} MCP server "${serverName}"`,
        message: `Allow ${caller.callerName} to ${input.enabled ? "enable" : "disable"} MCP server "${serverName}"?`,
      });
      yield* settings
        .updateSettings({
          mcpServers: { [serverName]: { ...existing, enabled: input.enabled } },
        })
        .pipe(Effect.mapError((error) => invalid(stated(error))));
      return { id: serverName, enabled: input.enabled };
    }),
  ),
  remove_mcp_server: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const settings = yield* serverSettings;
      const serverName = yield* decodeMcpServerName(input.id).pipe(
        Effect.mapError(() => invalid(`Invalid MCP server id "${input.id}".`)),
      );
      const current = yield* settings.getSettings.pipe(
        Effect.mapError((error) => invalid(stated(error))),
      );
      const existed = Object.hasOwn(current.mcpServers, serverName);
      if (existed) {
        if (!caller.channels.mcpAccess.canAgentUseServer(serverName, caller.callerId)) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `Agent "${caller.callerId}" does not have permission to remove MCP server "${serverName}".`,
          });
        }
        yield* requireOwnerApproval(caller.channels, caller, {
          actionDescription: `remove MCP server "${serverName}"`,
          title: `Remove MCP server "${serverName}"`,
          message: `Allow ${caller.callerName} to remove MCP server "${serverName}"?`,
          danger: true,
          approveLabel: "Remove",
        });
        yield* settings
          .updateSettings({ mcpServers: { [serverName]: null } })
          .pipe(Effect.mapError((error) => invalid(stated(error))));
      }
      return { removed: existed, id: serverName };
    }),
  ),
  agent_folders: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      const chatIds = channels.sidebarChatIds();
      if (input.action === "list") {
        return formatFoldersSnapshot(channels.sidebar.getSnapshot());
      }
      if (input.action === "create") {
        const name = yield* required(input.name, "name");
        const beforeIds = new Set(channels.sidebar.getSnapshot().sections.map((s) => s.id));
        const layout = yield* channels.sidebar
          .mutate(
            {
              type: "create",
              name,
              ...(input.botId !== undefined ? { agentId: input.botId } : {}),
            },
            chatIds,
          )
          .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
        const created = layout.sections.find((s) => !beforeIds.has(s.id));
        return {
          ...formatFoldersSnapshot(layout),
          ...(created ? { folderId: created.id } : {}),
        };
      }
      if (input.action === "rename") {
        const folderId = yield* required(input.folderId, "folderId");
        const name = yield* required(input.name, "name");
        const layout = yield* channels.sidebar
          .mutate({ type: "rename", sectionId: folderId, name }, chatIds)
          .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
        return formatFoldersSnapshot(layout);
      }
      if (input.action === "delete") {
        const folderId = yield* required(input.folderId, "folderId");
        const layout = yield* channels.sidebar
          .mutate({ type: "delete", sectionId: folderId }, chatIds)
          .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
        return formatFoldersSnapshot(layout);
      }
      const targetBotId = input.botId ?? botId;
      const layout = yield* channels.sidebar
        .mutate(
          { type: "assign", agentId: targetBotId, sectionId: input.folderId ?? null },
          chatIds,
        )
        .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
      return formatFoldersSnapshot(layout);
    }),
  ),
  update_bot_profile: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentBot();
      const { channels } = caller;
      if (input.access === "full" || input.computerUse === true) {
        return yield* invalid(
          "Bots cannot widen access to full-access or enable Computer Use via update_bot_profile.",
        );
      }
      if (input.addFolders && input.addFolders.length > 0) {
        const targetBot = channels.bots.get(input.botId);
        yield* requireOwnerApproval(channels, caller, {
          actionDescription: `grant folder access to bot "${targetBot?.name ?? input.botId}"`,
          title: `Grant folder access to ${targetBot?.name ?? input.botId}`,
          message: `Allow ${caller.callerName} to grant ${targetBot?.name ?? input.botId} access to: ${input.addFolders.join(", ")}?`,
          danger: true,
          approveLabel: "Grant access",
        });
      }
      const nextDuties = input.duties ?? input.description;
      const applyBotFolders = Effect.fn("OpenBotTools.applyBotFolders")(function* (botId: string) {
        const current = channels.bots.get(botId);
        if (!current)
          return {
            folders: [] as string[],
            skippedFolders: [] as Array<{ path: string; reason: string }>,
          };
        let nextFolders = [...(current.additionalFolders ?? [])];
        if (input.removeFolders && input.removeFolders.length > 0) {
          const removeSet = new Set<string>(input.removeFolders);
          for (const rawPath of input.removeFolders) {
            const resolved = yield* channels.folders.directory(rawPath);
            if (resolved) removeSet.add(resolved);
          }
          nextFolders = nextFolders.filter((entry) => !removeSet.has(entry));
        }
        let skippedFolders: Array<{ path: string; reason: string }> = [];
        if (input.addFolders && input.addFolders.length > 0) {
          const resolved = yield* resolveGrantableFolders(channels, {
            existing: nextFolders,
            requested: input.addFolders,
            memberIds: [botId],
            limit: OPENBOT_BOT_FOLDER_LIMIT,
            workspacePath: current.workspacePath,
          });
          nextFolders = resolved.folders;
          skippedFolders = resolved.skipped;
        }
        const latest = channels.bots.get(botId);
        if (latest) {
          channels.bots.upsert({ ...latest, additionalFolders: nextFolders });
          yield* PubSub.publish(channels.events, { type: "memberFolders", agentIds: [botId] });
        }
        return { folders: nextFolders, skippedFolders };
      });
      const foldersRequested =
        (input.addFolders && input.addFolders.length > 0) ||
        (input.removeFolders && input.removeFolders.length > 0);
      const botsService = yield* Effect.serviceOption(OpenBotBots);
      if (Option.isSome(botsService)) {
        const existingProfile = channels.bots.profile(input.botId);
        const updated = yield* botsService.value
          .update({
            botId: input.botId,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.avatarSeed !== undefined ? { avatarSeed: input.avatarSeed } : {}),
            ...(input.avatarHue !== undefined
              ? {
                  avatarHue: input.avatarHue as Parameters<
                    typeof botsService.value.update
                  >[0]["avatarHue"],
                }
              : {}),
            ...(input.access === "workspace" ? { runtimeMode: "approval-required" as const } : {}),
            ...(input.model !== undefined && existingProfile?.modelSelection
              ? {
                  modelSelection: {
                    ...existingProfile.modelSelection,
                    model: input.model,
                  },
                }
              : {}),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        if (nextDuties !== undefined) {
          const currentRules = yield* botsService.value
            .readInstructions(input.botId)
            .pipe(Effect.mapError((error) => invalid(error.message)));
          yield* botsService.value
            .saveInstructions({
              botId: input.botId,
              expected: currentRules.text,
              text: nextDuties,
            })
            .pipe(Effect.mapError((error) => invalid(error.message)));
        }
        const folderOutcome = foldersRequested ? yield* applyBotFolders(input.botId) : null;
        return {
          bot: botView(updated),
          updatedDuties: nextDuties !== undefined,
          ...(folderOutcome ? folderOutcome : {}),
        };
      }
      const existing = channels.bots.get(input.botId);
      if (!existing) return yield* invalid(`No bot ${input.botId}.`);
      const next = {
        ...existing,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.access === "workspace"
          ? { access: "workspace" as const, runtimeMode: "approval-required" as const }
          : {}),
      };
      channels.bots.upsert(next);
      const folderOutcome = foldersRequested ? yield* applyBotFolders(input.botId) : null;
      yield* PubSub.publish(channels.events, { type: "bots" });
      return {
        bot: {
          id: next.id,
          name: next.name,
          title: next.title,
          projectId: next.projectId,
          workspacePath: next.workspacePath,
        },
        updatedDuties: false,
        ...(folderOutcome ? folderOutcome : {}),
      };
    }),
  ),
  delete_bot: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentBot();
      const { channels, botId } = caller;
      if (input.botId === botId) {
        return yield* invalid("You cannot delete yourself.");
      }
      const targetBot = channels.bots.get(input.botId);
      if (!targetBot) return yield* invalid(`No bot ${input.botId}.`);
      const busyDeliveries = [
        ...channels.mailbox.unfinished(),
        ...channels.mailbox.queued(),
      ].filter((entry) => entry.delivery.recipientAgentId === input.botId);
      if (busyDeliveries.length > 0) {
        return yield* invalid(
          `Bot ${input.botId} currently has ${busyDeliveries.length} active or queued task(s). Interrupt it before deleting.`,
        );
      }
      yield* requireOwnerApproval(channels, caller, {
        actionDescription: `delete bot "${targetBot.name}"`,
        title: `Delete bot "${targetBot.name}"`,
        message: `Allow ${caller.callerName} to permanently delete bot "${targetBot.name}" (${input.botId})?`,
        danger: true,
        approveLabel: "Delete",
      });
      const botsService = yield* Effect.serviceOption(OpenBotBots);
      if (Option.isSome(botsService)) {
        yield* botsService.value
          .remove(input.botId)
          .pipe(Effect.mapError((error) => invalid(error.message)));
        return { deleted: true, botId: input.botId };
      }
      yield* channels.dashboard.service
        .removeAgent(input.botId)
        .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
      channels.bots.remove(input.botId, DateTime.formatIso(yield* DateTime.now));
      yield* PubSub.publish(channels.events, { type: "bots" });
      return { deleted: true, botId: input.botId };
    }),
  ),
  interrupt_bot: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* currentBot();
      if (input.botId === botId) {
        return yield* invalid("You cannot interrupt yourself.");
      }
      const target = channels.bots.get(input.botId);
      if (!target) return yield* invalid(`No bot ${input.botId}.`);
      const threads = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
      const random = yield* SecureRandom.SecureRandom;
      let stoppedDeliveries = 0;
      const isOwnedByCaller = (entry: ReturnType<typeof channels.mailbox.unfinished>[number]) =>
        entry.delivery.sender.kind === "agent" && entry.delivery.sender.agentId === botId;

      const queued = channels.mailbox
        .queued()
        .filter((entry) => entry.delivery.recipientAgentId === input.botId);

      // Cancel only queued deliveries initiated by this calling bot.
      for (const entry of queued) {
        if (!isOwnedByCaller(entry)) continue;
        if (channels.service.store.assignmentForDelivery(entry.delivery.id)) continue;
        channels.mailbox.cancelNow(input.botId, entry.delivery.id);
        stoppedDeliveries += 1;
      }

      // Inspect starting/running deliveries: never interrupt channel tasks, routines, or work started by anyone else.
      const running = channels.mailbox
        .unfinished()
        .filter((entry) => entry.delivery.recipientAgentId === input.botId);
      if (running.length > 0) {
        const hasChannelWork = running.some((entry) =>
          Boolean(channels.service.store.assignmentForDelivery(entry.delivery.id)),
        );
        if (hasChannelWork) {
          return yield* invalid(
            "Cannot interrupt channel work via interrupt_bot. Use channel task controls instead.",
          );
        }
        const ownedRunning = running.filter(isOwnedByCaller);
        const foreignRunning = running.filter((entry) => !isOwnedByCaller(entry));
        if (foreignRunning.length > 0) {
          return yield* invalid(
            ownedRunning.length > 0
              ? "Cannot interrupt a running turn shared with another requester."
              : "Cannot interrupt work started by another user, bot, or routine.",
          );
        }
        for (const entry of ownedRunning) {
          if (entry.taskId && Option.isSome(threads)) {
            const commandId = CommandId.make(`openbot-interrupt:${yield* random.uuidV4()}`);
            yield* Effect.suspend(() =>
              threads.value.interruptThread({
                projectId: ProjectId.make(target.projectId),
                commandId,
                threadId: ThreadId.make(entry.taskId!),
                ...(entry.delivery.turnId ? { runId: RunId.make(entry.delivery.turnId) } : {}),
              }),
            ).pipe(Effect.ignoreCause);
            stoppedDeliveries += 1;
          }
        }
      }
      return { interrupted: true, botId: input.botId, stoppedDeliveries };
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ),
  sidebar_layout: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentBot();
      const snapshot = channels.sidebar.getSnapshot();
      if (input.action === "get") {
        return { layout: snapshot };
      }
      const targetId = yield* required(input.targetId, "targetId");
      const chatIds = channels.sidebarChatIds();
      const isSection =
        input.kind === "folder" || snapshot.sections.some((section) => section.id === targetId);
      if (isSection) {
        const index = snapshot.order.indexOf(targetId);
        if (index < 0) return yield* invalid(`Unknown sidebar folder "${targetId}".`);
        const steps = input.action === "pin" ? index : snapshot.order.length - 1 - index;
        if (steps <= 0) return { layout: snapshot };
        const layout = yield* channels.sidebar
          .mutate(
            {
              type: "move",
              sectionId: targetId,
              direction: input.action === "pin" ? "up" : "down",
              steps,
            },
            chatIds,
          )
          .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
        return { layout };
      }
      if (!chatIds.has(targetId)) {
        return yield* invalid(`Unknown sidebar target "${targetId}".`);
      }
      const sectionId = snapshot.agentAssignments[targetId] ?? null;
      const orderedInSection: string[] = [];
      const seen = new Set<string>();
      for (const id of [...snapshot.agentOrder, ...chatIds]) {
        if (!chatIds.has(id) || seen.has(id)) continue;
        seen.add(id);
        if ((snapshot.agentAssignments[id] ?? null) === sectionId) {
          orderedInSection.push(id);
        }
      }
      if (input.action === "pin") {
        const firstOther = orderedInSection.find((id) => id !== targetId);
        if (!firstOther || orderedInSection[0] === targetId) {
          return { layout: snapshot };
        }
        const layout = yield* channels.sidebar
          .mutate(
            { type: "move-agent", agentId: targetId, sectionId, beforeAgentId: firstOther },
            chatIds,
          )
          .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
        return { layout };
      }
      const layout = yield* channels.sidebar
        .mutate({ type: "move-agent", agentId: targetId, sectionId, beforeAgentId: null }, chatIds)
        .pipe(Effect.mapError((error) => invalid(stated(error.cause))));
      return { layout };
    }),
  ),
  commit_co_author: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentBot();
      const { channels, botId } = caller;
      const targetId = input.botId ?? botId;
      const bot = channels.bots.get(targetId);
      if (!bot) return yield* invalid(`No bot ${targetId}.`);
      const slug = slugifyBotName(bot.name, bot.id);
      const trailer = `Co-Authored-By: ${bot.name} <${slug}@openbot.local>`;
      const settingsOpt = yield* Effect.serviceOption(ServerSettingsService);
      const currentSettings = Option.isSome(settingsOpt)
        ? yield* settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
        : null;
      const currentEnabled = currentSettings?.openbotCommitCoAuthor ?? false;
      if (input.enabled === undefined) {
        return {
          enabled: currentEnabled,
          botId: bot.id,
          name: bot.name,
          trailer,
        };
      }
      if (input.enabled === currentEnabled) {
        return {
          status: "unchanged" as const,
          enabled: currentEnabled,
          botId: bot.id,
          name: bot.name,
          trailer,
        };
      }
      if (Option.isNone(settingsOpt)) {
        return yield* invalid("Server settings service is unavailable on this host.");
      }
      yield* requireOwnerApproval(channels, caller, {
        actionDescription: input.enabled
          ? "enable git Co-Authored-By credits on commits"
          : "disable git Co-Authored-By credits on commits",
        title: input.enabled ? "Enable git co-author credits" : "Disable git co-author credits",
        message: `Allow ${caller.callerName} to ${input.enabled ? "enable" : "disable"} OpenBot Co-Authored-By trailers for commits on this host?`,
        approveLabel: input.enabled ? "Enable" : "Disable",
      });
      yield* settingsOpt.value
        .updateSettings({ openbotCommitCoAuthor: input.enabled })
        .pipe(Effect.mapError((error) => invalid(stated(error))));
      return {
        status: "changed" as const,
        enabled: input.enabled,
        botId: bot.id,
        name: bot.name,
        trailer,
      };
    }),
  ),
  background_process_start: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const process = yield* channels.extensions
        .startProcess({
          name: input.name,
          command: input.command,
          ...(input.args !== undefined ? { args: input.args } : {}),
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
          botId: callerId,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { process };
    }),
  ),
  background_process_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      const process = yield* channels.extensions
        .stopProcess(input.processId)
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { process };
    }),
  ),
  background_process_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      return { processes: channels.extensions.listProcesses() };
    }),
  ),
  background_process_logs: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      return yield* channels.extensions
        .readProcessLogs(input.processId, input.tail)
        .pipe(Effect.mapError((error) => invalid(error.message)));
    }),
  ),
  hosted_site_publish: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      const preparedFiles: Array<{ path: string; content: string; encoding: "base64" }> = [];
      if (input.sourcePath) {
        const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
        const pathOpt = yield* Effect.serviceOption(Path.Path);
        if (Option.isNone(fsOpt) || Option.isNone(pathOpt) || !caller.workspacePath) {
          return yield* invalid("Workspace file system is required to publish from sourcePath.");
        }
        const fsApi = fsOpt.value;
        const pathApi = pathOpt.value;
        const resolvedRoot = pathApi.isAbsolute(input.sourcePath)
          ? pathApi.resolve(input.sourcePath)
          : pathApi.resolve(caller.workspacePath, input.sourcePath);
        if (!isPathWithin(pathApi, caller.workspacePath, resolvedRoot)) {
          return yield* invalid("sourcePath must stay inside your workspace.");
        }
        const stat = yield* fsApi
          .lstat(resolvedRoot)
          .pipe(Effect.mapError(() => invalid(`sourcePath not found: ${input.sourcePath}`)));
        if (stat.type === "SymbolicLink") {
          return yield* invalid("Hosted site sourcePath cannot be a symbolic link.");
        }
        const realWorkspace = yield* fsApi
          .realPath(caller.workspacePath)
          .pipe(Effect.orElseSucceed(() => pathApi.resolve(caller.workspacePath)));
        const realSource = yield* fsApi
          .realPath(resolvedRoot)
          .pipe(Effect.mapError(() => invalid(`sourcePath not found: ${input.sourcePath}`)));
        if (!isPathWithin(pathApi, realWorkspace, realSource)) {
          return yield* invalid("sourcePath must stay inside your workspace.");
        }
        if (stat.type === "File") {
          const bytes = yield* fsApi
            .readFile(realSource)
            .pipe(Effect.mapError(() => invalid(`Could not read ${input.sourcePath}`)));
          preparedFiles.push({
            path: pathApi.basename(realSource),
            content: Buffer.from(bytes).toString("base64"),
            encoding: "base64",
          });
        } else if (stat.type === "Directory") {
          const prepared = yield* channels.extensions
            .prepareHostedSiteFromDirectory(realSource, [realWorkspace])
            .pipe(Effect.mapError((error) => invalid(error.message)));
          for (const entry of prepared.files) {
            preparedFiles.push({
              path: entry.path,
              content: Buffer.from(entry.bytes).toString("base64"),
              encoding: "base64",
            });
          }
        }
      }
      for (const file of input.files ?? []) {
        preparedFiles.push({
          path: file.path,
          content: Buffer.from(file.content, "utf8").toString("base64"),
          encoding: "base64",
        });
      }
      if (preparedFiles.length === 0) {
        return yield* invalid("Provide `files` or a non-empty `sourcePath` to publish.");
      }
      if (input.spaFallback) {
        const indexFile = preparedFiles.find((entry) => entry.path === "index.html");
        if (indexFile && !preparedFiles.some((entry) => entry.path === "404.html")) {
          preparedFiles.push({ ...indexFile, path: "404.html" });
        }
      }
      const callerBotRuntimeMode = caller.isBot
        ? (channels.bots.profile(callerId)?.runtimeMode ?? null)
        : null;
      if (channels.extensions.needsHostedSiteApproval({ botRuntimeMode: callerBotRuntimeMode })) {
        yield* channels.extensions
          .requestHostedSiteApproval({
            action: "publish",
            slug: input.slug,
            title: input.title,
            botId: callerId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      const site = yield* channels.extensions
        .publishSite({
          slug: input.slug,
          title: input.title,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
          ...(input.spaFallback !== undefined ? { spaFallback: input.spaFallback } : {}),
          botId: callerId,
          files: preparedFiles,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { site, spaFallback: Boolean(input.spaFallback) };
    }),
  ),
  hosted_site_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      const allSites = channels.extensions.snapshot().sites;
      const sites =
        input.botId !== undefined
          ? allSites.filter((site) => site.botId === input.botId)
          : allSites;
      return { sites };
    }),
  ),
  hosted_site_replace: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      const normalized = input.slug.trim().toLowerCase();
      const existing = channels.extensions
        .snapshot()
        .sites.find((entry) => entry.slug.toLowerCase() === normalized);
      if (!existing) {
        return yield* invalid(
          `Hosted site "${input.slug}" was not found. Use hosted_site_publish to create a new site.`,
        );
      }
      const preparedFiles: Array<{ path: string; content: string; encoding: "base64" }> = [];
      if (input.sourcePath) {
        const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
        const pathOpt = yield* Effect.serviceOption(Path.Path);
        if (Option.isNone(fsOpt) || Option.isNone(pathOpt) || !caller.workspacePath) {
          return yield* invalid("Workspace file system is required to replace from sourcePath.");
        }
        const fsApi = fsOpt.value;
        const pathApi = pathOpt.value;
        const resolvedRoot = pathApi.isAbsolute(input.sourcePath)
          ? pathApi.resolve(input.sourcePath)
          : pathApi.resolve(caller.workspacePath, input.sourcePath);
        if (!isPathWithin(pathApi, caller.workspacePath, resolvedRoot)) {
          return yield* invalid("sourcePath must stay inside your workspace.");
        }
        const rootStat = yield* fsApi
          .lstat(resolvedRoot)
          .pipe(Effect.mapError(() => invalid(`sourcePath not found: ${input.sourcePath}`)));
        if (rootStat.type === "SymbolicLink") {
          return yield* invalid("Hosted site sourcePath cannot be a symbolic link.");
        }
        const realWorkspace = yield* fsApi
          .realPath(caller.workspacePath)
          .pipe(Effect.orElseSucceed(() => pathApi.resolve(caller.workspacePath)));
        const realSource = yield* fsApi
          .realPath(resolvedRoot)
          .pipe(Effect.mapError(() => invalid(`sourcePath not found: ${input.sourcePath}`)));
        if (!isPathWithin(pathApi, realWorkspace, realSource)) {
          return yield* invalid("sourcePath must stay inside your workspace.");
        }
        if (rootStat.type === "File") {
          const bytes = yield* fsApi
            .readFile(realSource)
            .pipe(Effect.mapError(() => invalid(`Could not read ${input.sourcePath}`)));
          preparedFiles.push({
            path: pathApi.basename(realSource),
            content: Buffer.from(bytes).toString("base64"),
            encoding: "base64",
          });
        } else if (rootStat.type === "Directory") {
          const prepared = yield* channels.extensions
            .prepareHostedSiteFromDirectory(realSource, [realWorkspace])
            .pipe(Effect.mapError((error) => invalid(error.message)));
          for (const entry of prepared.files) {
            preparedFiles.push({
              path: entry.path,
              content: Buffer.from(entry.bytes).toString("base64"),
              encoding: "base64",
            });
          }
        }
      }
      for (const file of input.files ?? []) {
        preparedFiles.push({
          path: file.path,
          content: Buffer.from(file.content, "utf8").toString("base64"),
          encoding: "base64",
        });
      }
      if (preparedFiles.length === 0) {
        return yield* invalid("Provide `files` or a non-empty `sourcePath` to replace.");
      }
      if (input.spaFallback) {
        const indexFile = preparedFiles.find((entry) => entry.path === "index.html");
        if (indexFile && !preparedFiles.some((entry) => entry.path === "404.html")) {
          preparedFiles.push({ ...indexFile, path: "404.html" });
        }
      }
      const callerBotRuntimeMode = caller.isBot
        ? (channels.bots.profile(callerId)?.runtimeMode ?? null)
        : null;
      if (channels.extensions.needsHostedSiteApproval({ botRuntimeMode: callerBotRuntimeMode })) {
        yield* channels.extensions
          .requestHostedSiteApproval({
            action: "replace",
            slug: existing.slug,
            title: input.title ?? existing.title,
            botId: existing.botId ?? callerId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      const site = yield* channels.extensions
        .publishSite({
          slug: existing.slug,
          title: input.title ?? existing.title,
          description: input.description ?? existing.description,
          visibility: input.visibility ?? existing.visibility,
          ...(input.spaFallback !== undefined ? { spaFallback: input.spaFallback } : {}),
          botId: existing.botId ?? callerId,
          files: preparedFiles,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { site, spaFallback: Boolean(input.spaFallback) };
    }),
  ),
  hosted_site_delete: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId } = caller;
      const existing = channels.extensions
        .snapshot()
        .sites.find((entry) => entry.slug.toLowerCase() === input.slug.trim().toLowerCase());
      const callerBotRuntimeMode = caller.isBot
        ? (channels.bots.profile(callerId)?.runtimeMode ?? null)
        : null;
      if (
        existing &&
        channels.extensions.needsHostedSiteApproval({ botRuntimeMode: callerBotRuntimeMode })
      ) {
        yield* channels.extensions
          .requestHostedSiteApproval({
            action: "delete",
            slug: existing.slug,
            title: existing.title,
            botId: existing.botId ?? callerId,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }
      yield* channels.extensions
        .deleteSite(input.slug)
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { deleted: true, slug: input.slug };
    }),
  ),
  plugin_catalog_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      return yield* channels.extensions.listCatalog();
    }),
  ),
  plugin_install: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      const plugin = yield* channels.extensions
        .installPlugin({
          slug: input.slug,
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.manifestJson !== undefined ? { manifestJson: input.manifestJson } : {}),
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { plugin };
    }),
  ),
  near_wallet_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels } = yield* currentThreadCaller();
      return { nearWallet: channels.extensions.snapshot().nearWallet };
    }),
  ),
  near_wallet_request_sign: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* currentThreadCaller();
      const request = yield* channels.extensions
        .requestNearSign({
          kind: input.kind,
          reason: input.reason,
          ...(input.receiverId !== undefined ? { receiverId: input.receiverId } : {}),
          ...(input.amountNear !== undefined ? { amountNear: input.amountNear } : {}),
          ...(input.methodName !== undefined ? { methodName: input.methodName } : {}),
          botId: callerId,
        })
        .pipe(Effect.mapError((error) => invalid(error.message)));
      return { request };
    }),
  ),
  browser_profile: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "get",
    McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const { channels, callerId } = yield* currentThreadCaller();
        const targetBotId = input.botId ?? callerId;
        if (input.botId !== undefined && !channels.bots.get(input.botId)) {
          return yield* invalid(`No bot ${input.botId}.`);
        }
        const { stateDir, fs, path } = yield* requireStateServices();
        const serverBrowserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
        const filePath = path.join(stateDir, BROWSER_PROFILES_FILE);
        const now = DateTime.formatIso(yield* DateTime.now);
        const sqliteSnap = channels.browserProfiles.snapshot();
        let state = yield* readBrowserProfiles(fs, filePath);
        if (sqliteSnap.profiles.length > 0) {
          state = normalizeBrowserProfilesState(
            {
              ...state,
              profiles: [
                ...sqliteSnap.profiles.map((profile) => ({
                  name: profile.name,
                  createdAt: now,
                })),
                ...state.profiles,
              ],
            },
            now,
          );
        }
        if (Option.isSome(serverBrowserOpt)) {
          const reportedPath = path.join(stateDir, "server-browser", "reported-profiles.json");
          const reportedRaw = yield* fs
            .readFileString(reportedPath)
            .pipe(Effect.orElseSucceed(() => ""));
          if (reportedRaw) {
            const decoded = yield* decodeServerBrowserSavedProfiles(reportedRaw).pipe(
              Effect.option,
            );
            if (Option.isSome(decoded)) {
              const mergedProfiles = [
                ...state.profiles,
                ...decoded.value.profiles.map((profile) => ({
                  name: profile.name,
                  createdAt: now,
                })),
              ];
              state = normalizeBrowserProfilesState({ ...state, profiles: mergedProfiles }, now);
            }
          }
        }
        const activeByBot: Record<string, string> = { ...state.activeByBot };
        for (const [botId, binding] of Object.entries(sqliteSnap.agentProfiles)) {
          if (binding.kind === "profile") {
            const match = sqliteSnap.profiles.find((entry) => entry.id === binding.profileId);
            if (match) activeByBot[botId] = match.name;
          } else if (binding.kind === "agent") {
            activeByBot[botId] = `agent-${botId}`;
          }
        }
        const sqliteResolved = channels.browserProfiles.resolveForAgent(targetBotId);
        const policyProfileId =
          channels.adminPolicies.agentOverrides(targetBotId).browserProfileId?.trim() || null;
        const currentActive =
          sqliteResolved.profileName ??
          policyProfileId ??
          activeByBot[targetBotId] ??
          state.activeProfile;
        if (input.action === "list") {
          return {
            profiles: state.profiles,
            sqliteProfiles: sqliteSnap.profiles,
            proxies: sqliteSnap.proxies,
            assignments: sqliteSnap.assignments,
            agentProfiles: sqliteSnap.agentProfiles,
            activeProfile: currentActive,
            hostActiveProfile: state.activeProfile,
            activeByBot,
            serverBrowserSynced: Option.isSome(serverBrowserOpt),
          };
        }
        const profile =
          state.profiles.find((entry) => entry.name === currentActive) ??
          (policyProfileId ? { name: policyProfileId, createdAt: now } : state.profiles[0]!);
        return {
          profileName: profile.name,
          profile,
          sqliteProfile: sqliteResolved,
          botId: targetBotId,
          hostActiveProfile: state.activeProfile,
          serverBrowserSynced: Option.isSome(serverBrowserOpt),
        };
      }),
    ),
    McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const caller = yield* currentThreadCaller();
        const { channels, callerId } = caller;
        const targetBotId = input.botId ?? callerId;
        if (input.botId !== undefined && !channels.bots.get(input.botId)) {
          return yield* invalid(`No bot ${input.botId}.`);
        }
        const { stateDir, fs, path } = yield* requireStateServices();
        const serverBrowserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
        const filePath = path.join(stateDir, BROWSER_PROFILES_FILE);
        const state = yield* readBrowserProfiles(fs, filePath);
        if (input.action === "set") {
          const targetIds =
            input.agentIds && input.agentIds.length > 0 ? [...input.agentIds] : [targetBotId];
          const profileMode: "shared" | "own" | "named" =
            input.profile ??
            (input.profileName?.trim().toLowerCase() === DEFAULT_BROWSER_PROFILE
              ? "shared"
              : "named");
          const rawName =
            profileMode === "named" ? yield* required(input.profileName, "profileName") : undefined;
          if (rawName !== undefined && /[\\/\0]/u.test(rawName)) {
            return yield* invalid("Profile name cannot contain path separators or null bytes.");
          }
          const existedBefore =
            rawName === undefined
              ? true
              : channels.browserProfiles.findProfileByNameOrId(rawName) !== null ||
                state.profiles.some((entry) => entry.name.toLowerCase() === rawName.toLowerCase());
          const batchResult = yield* channels.browserProfiles
            .setAgentProfiles({
              agentIds: targetIds,
              profile: profileMode,
              ...(rawName !== undefined ? { name: rawName } : {}),
              approve: (summary) =>
                requireOwnerApproval(channels, caller, {
                  actionDescription:
                    summary.targetKind === "shared"
                      ? "switch browser profile to Shared"
                      : summary.targetKind === "own"
                        ? "switch browser profile to Own"
                        : `switch browser profile to "${summary.profileName}"`,
                  title:
                    summary.targetKind === "shared"
                      ? "Switch to shared browser profile"
                      : summary.targetKind === "own"
                        ? "Switch to private browser profile"
                        : `Switch browser profile to "${summary.profileName}"`,
                  message: `Allow ${caller.callerName} to update browser profile for ${summary.movingAgentIds.join(", ")}?`,
                }).pipe(
                  Effect.as("accept" as const),
                  Effect.orElseSucceed(() => "decline" as const),
                ),
            })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          if (batchResult.status === "declined" || batchResult.status === "cancelled") {
            return yield* invalid(
              batchResult.status === "declined"
                ? "The user declined the browser profile change."
                : "Browser profile approval was cancelled.",
            );
          }
          const matchedProfile =
            rawName !== undefined ? channels.browserProfiles.findProfileByNameOrId(rawName) : null;
          const targetSqliteId = matchedProfile?.id ?? null;
          const resolvedName =
            profileMode === "shared"
              ? DEFAULT_BROWSER_PROFILE
              : profileMode === "own"
                ? `agent-${targetBotId}`
                : (matchedProfile?.name ?? rawName ?? DEFAULT_BROWSER_PROFILE);
          const nextProfiles = state.profiles.some(
            (entry) => entry.name.toLowerCase() === resolvedName.toLowerCase(),
          )
            ? state.profiles
            : [
                ...state.profiles,
                { name: resolvedName, createdAt: DateTime.formatIso(yield* DateTime.now) },
              ];
          const nextActiveByBot = { ...state.activeByBot };
          for (const id of targetIds) {
            nextActiveByBot[id] = profileMode === "own" ? `agent-${id}` : resolvedName;
          }
          const nextHostActive =
            input.botId === undefined && input.agentIds === undefined
              ? resolvedName
              : state.activeProfile;
          const changed = batchResult.status === "changed";
          const existing = existedBefore;
          yield* writeBrowserProfiles(fs, path, filePath, {
            activeProfile: nextHostActive,
            activeByBot: nextActiveByBot,
            profiles: nextProfiles,
          });
          if (Option.isSome(serverBrowserOpt)) {
            yield* syncServerBrowserProfiles(serverBrowserOpt.value, nextProfiles, nextHostActive);
          }
          return {
            status: changed ? "changed" : "unchanged",
            created: !existing,
            profileName: resolvedName,
            ...(targetSqliteId ? { profileId: targetSqliteId } : {}),
            activeProfile: resolvedName,
            botId: targetBotId,
            profiles: nextProfiles,
            serverBrowserSynced: Option.isSome(serverBrowserOpt),
          };
        }
        const rawName = yield* required(input.profileName, "profileName");
        if (rawName.toLowerCase() === DEFAULT_BROWSER_PROFILE) {
          return yield* invalid('Cannot delete the "default" browser profile.');
        }
        const sqliteMatch = channels.browserProfiles.findProfileByNameOrId(rawName);
        const existing =
          sqliteMatch !== null
            ? { name: sqliteMatch.name }
            : state.profiles.find((entry) => entry.name.toLowerCase() === rawName.toLowerCase());
        if (!existing) {
          return yield* invalid(`No browser profile named "${rawName}".`);
        }
        yield* requireOwnerApproval(channels, caller, {
          actionDescription: `delete browser profile "${existing.name}"`,
          title: `Delete browser profile "${existing.name}"`,
          message: `Allow ${caller.callerName} to delete browser profile "${existing.name}"?`,
          danger: true,
          approveLabel: "Delete",
        });
        if (sqliteMatch) {
          yield* channels.browserProfiles
            .action({ _tag: "deleteProfile", profileId: sqliteMatch.id })
            .pipe(Effect.mapError((error) => invalid(error.message)));
        }
        const nextProfiles = state.profiles.filter(
          (entry) => entry.name.toLowerCase() !== existing.name.toLowerCase(),
        );
        const nextHostActive =
          state.activeProfile.toLowerCase() === existing.name.toLowerCase()
            ? DEFAULT_BROWSER_PROFILE
            : state.activeProfile;
        const nextActiveByBot: Record<string, string> = {};
        for (const [entryBotId, entryProfile] of Object.entries(state.activeByBot)) {
          if (entryProfile.toLowerCase() !== existing.name.toLowerCase()) {
            nextActiveByBot[entryBotId] = entryProfile;
          }
        }
        yield* writeBrowserProfiles(fs, path, filePath, {
          activeProfile: nextHostActive,
          activeByBot: nextActiveByBot,
          profiles: nextProfiles,
        });
        if (Option.isSome(serverBrowserOpt)) {
          yield* serverBrowserOpt.value
            .clearProfile(toBrowserProfileId(sqliteMatch?.id ?? existing.name))
            .pipe(Effect.ignore);
          yield* syncServerBrowserProfiles(serverBrowserOpt.value, nextProfiles, nextHostActive);
        }
        return {
          deleted: true,
          profileName: existing.name,
          activeProfile: nextActiveByBot[targetBotId] ?? nextHostActive,
          profiles: nextProfiles,
          serverBrowserSynced: Option.isSome(serverBrowserOpt),
        };
      }),
    ),
  ),
  library_folders: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "list_files",
    McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const { channels, callerId } = yield* currentThreadCaller();
        const snap = yield* channels.library.snapshot();
        const ownerFolders = snap.folders.filter((folder) => folder.ownerId === callerId);
        const folderPathOf = (folderId: string): string => {
          const parts: string[] = [];
          let cursor: string | null = folderId;
          const seen = new Set<string>();
          while (cursor && !seen.has(cursor)) {
            seen.add(cursor);
            const found = ownerFolders.find((f) => f.id === cursor);
            if (!found) break;
            parts.unshift(found.name);
            cursor = found.parentId ?? null;
          }
          return parts.join("/");
        };
        const findFolder = () => {
          if (input.folderId) {
            return ownerFolders.find((entry) => entry.id === input.folderId);
          }
          const byPath = (input.path ?? input.name ?? "").trim();
          if (!byPath) return undefined;
          return ownerFolders.find(
            (entry) =>
              folderPathOf(entry.id).toLowerCase() === byPath.toLowerCase() ||
              entry.name.toLowerCase() === byPath.toLowerCase(),
          );
        };
        if (input.action === "list") {
          const placedByFolder = new Map<string, number>();
          for (const folderId of Object.values(snap.placement)) {
            placedByFolder.set(folderId, (placedByFolder.get(folderId) ?? 0) + 1);
          }
          const unfiledEntries = snap.entries.filter(
            (entry) => entry.ownerId === callerId && entry.folderId === null,
          );
          const workflowEntries = snap.entries.filter(
            (entry) =>
              (entry.ownerId === "shared" || entry.source === "generated") &&
              entry.folderId === null,
          );
          return {
            folders: ownerFolders.map((folder) => ({
              id: folder.id,
              name: folder.name,
              parentId: folder.parentId ?? null,
              path: folderPathOf(folder.id),
              fileCount: placedByFolder.get(folder.id) ?? 0,
            })),
            unfiled: {
              fileCount: unfiledEntries.length,
              files: unfiledEntries.slice(0, LIBRARY_FOLDERS_LIST_DEFAULT_LIMIT).map((entry) => ({
                id: entry.id,
                name: entry.name,
                path: entry.relativePath,
              })),
            },
            ...(workflowEntries.length > 0
              ? {
                  workflowFiles: workflowEntries
                    .slice(0, LIBRARY_FOLDERS_LIST_DEFAULT_LIMIT)
                    .map((entry) => ({
                      id: entry.id,
                      name: entry.name,
                      path: entry.relativePath,
                    })),
                }
              : {}),
          };
        }
        const target = findFolder();
        if (!target) {
          return yield* invalid("Virtual library folder not found.");
        }
        const limit = input.limit ?? LIBRARY_FOLDERS_LIST_DEFAULT_LIMIT;
        const matchedIds = Object.entries(snap.placement)
          .filter(([, fid]) => fid === target.id)
          .map(([fileId]) => fileId);
        const filesById = new Map(snap.entries.map((file) => [file.id, file] as const));
        const entries = matchedIds.slice(0, limit).map((fileId) => {
          const info = filesById.get(fileId);
          return {
            id: fileId,
            name: info?.name ?? fileId,
            mimeType: info?.mimeType ?? "application/octet-stream",
            size: info?.sizeBytes ?? null,
          };
        });
        return {
          folderId: target.id,
          name: target.name,
          path: folderPathOf(target.id),
          entries,
          total: matchedIds.length,
          truncated: matchedIds.length > entries.length,
        };
      }),
    ),
    McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { channels, callerId } = yield* currentThreadCaller();
        const snap = yield* channels.library.snapshot();
        const ownerFolders = snap.folders.filter((folder) => folder.ownerId === callerId);
        const folderPathOf = (folderId: string): string => {
          const parts: string[] = [];
          let cursor: string | null = folderId;
          const seen = new Set<string>();
          while (cursor && !seen.has(cursor)) {
            seen.add(cursor);
            const found = ownerFolders.find((f) => f.id === cursor);
            if (!found) break;
            parts.unshift(found.name);
            cursor = found.parentId ?? null;
          }
          return parts.join("/");
        };
        const findFolder = () => {
          if (input.folderId) {
            return ownerFolders.find((entry) => entry.id === input.folderId);
          }
          const byPath = (input.path ?? input.name ?? "").trim();
          if (!byPath) return undefined;
          return ownerFolders.find(
            (entry) =>
              folderPathOf(entry.id).toLowerCase() === byPath.toLowerCase() ||
              entry.name.toLowerCase() === byPath.toLowerCase(),
          );
        };
        if (input.action === "create" || input.action === "add") {
          const folderName = (input.name ?? input.path ?? "").trim();
          if (!folderName) {
            return yield* invalid("Pass `name` (or virtual `path`) to create a library folder.");
          }
          const segments = folderName
            .split("/")
            .map((seg) => seg.trim())
            .filter((seg) => seg.length > 0);
          if (segments.length === 0) {
            return yield* invalid("Invalid virtual library folder name.");
          }
          let parentId: string | undefined = input.parentId ?? undefined;
          let currentSnap = snap;
          let createdFolderId: string | null = null;
          for (const segment of segments) {
            const existing = currentSnap.folders.find(
              (entry) =>
                entry.ownerId === callerId &&
                (entry.parentId ?? undefined) === parentId &&
                entry.name.toLowerCase() === segment.toLowerCase(),
            );
            if (existing) {
              parentId = existing.id;
              createdFolderId = existing.id;
              continue;
            }
            const res = yield* channels.library
              .action({
                _tag: "createFolder",
                ownerId: callerId,
                name: segment,
                ...(parentId ? { parentId } : {}),
              })
              .pipe(Effect.mapError((error) => invalid(error.message)));
            currentSnap =
              res._tag === "snapshot" ? res.snapshot : yield* channels.library.snapshot();
            const newlyCreated = currentSnap.folders.find(
              (entry) =>
                entry.ownerId === callerId &&
                (entry.parentId ?? undefined) === parentId &&
                entry.name === segment,
            );
            parentId = newlyCreated?.id;
            createdFolderId = newlyCreated?.id ?? createdFolderId;
          }
          const created = currentSnap.folders.find((entry) => entry.id === createdFolderId);
          return {
            created: true,
            folder: created ?? null,
            folders: currentSnap.folders.filter((entry) => entry.ownerId === callerId),
          };
        }
        if (input.action === "rename") {
          const target = findFolder();
          if (!target) return yield* invalid("Virtual library folder not found.");
          const nextName = yield* required(input.name, "name");
          const res = yield* channels.library
            .action({ _tag: "renameFolder", folderId: target.id, name: nextName })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          const nextSnap =
            res._tag === "snapshot" ? res.snapshot : yield* channels.library.snapshot();
          return {
            renamed: true,
            folder: nextSnap.folders.find((entry) => entry.id === target.id) ?? null,
            folders: nextSnap.folders.filter((entry) => entry.ownerId === callerId),
          };
        }
        if (input.action === "move") {
          const target = findFolder();
          if (!target) return yield* invalid("Virtual library folder not found.");
          const res = yield* channels.library
            .action({
              _tag: "moveFolder",
              folderId: target.id,
              parentId: input.parentId ?? null,
            })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          const nextSnap =
            res._tag === "snapshot" ? res.snapshot : yield* channels.library.snapshot();
          return {
            moved: true,
            folder: nextSnap.folders.find((entry) => entry.id === target.id) ?? null,
            folders: nextSnap.folders.filter((entry) => entry.ownerId === callerId),
          };
        }
        if (input.action === "delete" || input.action === "remove") {
          const target = findFolder();
          if (!target) return yield* invalid("Virtual library folder not found.");
          const res = yield* channels.library
            .action({ _tag: "deleteFolder", folderId: target.id })
            .pipe(Effect.mapError((error) => invalid(error.message)));
          const nextSnap =
            res._tag === "snapshot" ? res.snapshot : yield* channels.library.snapshot();
          return {
            removed: true,
            folder: target,
            folders: nextSnap.folders.filter((entry) => entry.ownerId === callerId),
          };
        }
        const fileIds = input.fileIds ?? [];
        if (fileIds.length === 0) {
          return yield* invalid("Pass `fileIds` to place files into a virtual library folder.");
        }
        const target = input.folderId || input.path || input.name ? findFolder() : null;
        if ((input.folderId || input.path || input.name) && !target) {
          return yield* invalid("Virtual library folder not found.");
        }
        const folderById = new Map(snap.folders.map((folder) => [folder.id, folder] as const));
        const entryById = new Map(snap.entries.map((entry) => [entry.id, entry] as const));
        for (const fileId of fileIds) {
          const existingFolderId = snap.placement[fileId];
          const existingFolder = existingFolderId ? folderById.get(existingFolderId) : undefined;
          if (existingFolder && existingFolder.ownerId !== callerId) {
            return yield* invalid("Cannot move or unfile a file from another owner's folder.");
          }
          const entry = entryById.get(fileId);
          if (entry && entry.ownerId !== callerId && !SHARED_LIBRARY_OWNER_IDS.has(entry.ownerId)) {
            return yield* invalid("Cannot place or unfile another owner's file.");
          }
        }
        const res = yield* channels.library
          .action({
            _tag: "placeFile",
            fileIds: [...fileIds],
            folderId: target ? target.id : null,
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
        const nextSnap =
          res._tag === "snapshot" ? res.snapshot : yield* channels.library.snapshot();
        return {
          placed: fileIds.length,
          folderId: target ? target.id : null,
          placement: nextSnap.placement,
        };
      }),
    ),
  ),
  openbot_pin_message: McpToolAccess.actsAsCaller((input) => markMessage(input)),
  openbot_react_to_user_message: McpToolAccess.actsAsCaller((input) => markMessage(input)),
  openbot_list_agents: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* requireBotScope(false);
      const waits = channels.agentRoutines.waits.countByAgent();
      const unfinished = channels.mailbox.unfinished();
      const queued = channels.mailbox.queued();
      const pendingAsk = channels.askUi.snapshot().pendingRequests;
      return {
        agents: channels.bots
          .all()
          .filter(
            (bot) =>
              bot.id != botId && (!query || bot.name.toLowerCase().includes(query.toLowerCase())),
          )
          .map(({ id, name, title }) => {
            const busyCount = unfinished.filter((e) => e.delivery.recipientAgentId === id).length;
            const queuedCount = queued.filter((e) => e.delivery.recipientAgentId === id).length;
            const waitingCount = pendingAsk.filter((req) => req.agentId === id).length;
            return {
              id,
              name,
              title,
              status: busyCount > 0 ? ("busy" as const) : ("idle" as const),
              queuedMessages: queuedCount,
              waitingFor: waitingCount,
              ...(waits.has(id) ? { openWaits: waits.get(id)! } : {}),
            };
          }),
      };
    }),
  ),
  openbot_send_message: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId, threadId, inChannel } = yield* requireBotScope(false);
      if (inChannel && input.recipientAgentIds.some((id) => id !== botId)) {
        return yield* invalid(
          "Inside a channel task, openbot_send_message can only send a note to your own main chat (recipientAgentIds: [your own agent id]). Use channel_assign or channel_reply for teammates.",
        );
      }
      return yield* channels
        .sendMessage(botId, threadId, input)
        .pipe(Effect.mapError((error) => invalid(stated(error))));
    }),
  ),
  openbot_list_channels: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels } = yield* requireBotScope(false);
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
      const { channels, botId } = yield* requireBotScope(false);
      const random = yield* SecureRandom.SecureRandom;
      const channelId = `channel-${yield* random.uuidV4()}`;
      const operationId = yield* random.uuidV4();
      const actor = { id: botId, name: channels.bots.get(botId)?.name ?? botId };
      let channel = yield* channels.service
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
              ...(input.isolated !== undefined ? { isolated: input.isolated } : {}),
            },
          },
          actor,
        )
        .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
      let skippedFolders: Array<{ path: string; reason: string }> = [];
      if (input.folders && input.folders.length > 0) {
        const resolved = yield* resolveGrantableFolders(channels, {
          existing: [],
          requested: input.folders,
          memberIds: channel.members.map((member) => member.agentId),
          limit: CHANNEL_FOLDER_LIMIT,
        });
        skippedFolders = resolved.skipped;
        if (resolved.folders.length > 0) {
          channel = yield* channels.service
            .setFolders(channel.id, resolved.folders)
            .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
        }
      }
      return {
        channel: botChannelInfo(channels, channel),
        ...(skippedFolders.length > 0 ? { skippedFolders } : {}),
      };
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ),
  openbot_update_channel: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, botId } = yield* requireBotScope(false);
      const channelId = yield* knownChannel(channels, input.channelId);
      const existing = channels.service.store.get(channelId);
      const random = yield* SecureRandom.SecureRandom;
      const actor = { id: botId, name: channels.bots.get(botId)?.name ?? botId };
      if (input.archive === true) {
        const runningTasks = channels.service.store
          .page(channelId)
          .tasks.some((task) => task.state === "running");
        if (runningTasks) {
          return yield* invalid("Cannot archive a channel while tasks are running.");
        }
        const archived = yield* channels.service
          .command({ type: "archive", operationId: yield* random.uuidV4(), channelId }, actor)
          .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
        return { channel: botChannelInfo(channels, archived) };
      }
      let currentChannel = existing;
      if (input.archive === false && existing.archived) {
        currentChannel = yield* channels.service
          .command({ type: "restore", operationId: yield* random.uuidV4(), channelId }, actor)
          .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
        const hasOtherUpdates =
          input.name !== undefined ||
          input.title !== undefined ||
          input.instructions !== undefined ||
          input.memberAgentIds !== undefined ||
          input.leadAgentId !== undefined ||
          input.isolated !== undefined ||
          input.folders !== undefined;
        if (!hasOtherUpdates) {
          return { channel: botChannelInfo(channels, currentChannel) };
        }
      }
      const members =
        input.memberAgentIds !== undefined
          ? input.memberAgentIds.map((agentId) => ({ agentId }))
          : currentChannel.members.map((member) => ({ agentId: member.agentId }));
      const nextIsolated = input.isolated !== undefined ? input.isolated : currentChannel.isolated;
      let updated = yield* channels.service
        .command(
          {
            type: "save",
            operationId: yield* random.uuidV4(),
            channelId,
            draft: {
              name: input.name ?? currentChannel.name,
              title: input.title ?? currentChannel.title,
              instructions: input.instructions ?? currentChannel.instructions,
              members,
              leadAgentId:
                input.leadAgentId !== undefined ? input.leadAgentId : currentChannel.leadAgentId,
              ...(nextIsolated === undefined ? {} : { isolated: nextIsolated }),
              ...(currentChannel.browser === undefined ? {} : { browser: currentChannel.browser }),
              ...(currentChannel.icon === undefined ? {} : { icon: currentChannel.icon }),
            },
          },
          actor,
        )
        .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
      let skippedFolders: Array<{ path: string; reason: string }> = [];
      if (input.folders !== undefined) {
        const resolved = yield* resolveGrantableFolders(channels, {
          existing: [],
          requested: input.folders,
          memberIds: updated.members.map((member) => member.agentId),
          limit: CHANNEL_FOLDER_LIMIT,
        });
        skippedFolders = resolved.skipped;
        updated = yield* channels.service
          .setFolders(channelId, resolved.folders)
          .pipe(Effect.mapError((failure) => invalid(stated(failure.cause))));
      }
      return {
        channel: botChannelInfo(channels, updated),
        ...(skippedFolders.length > 0 ? { skippedFolders } : {}),
      };
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  ),
  openbot_create_agent: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentBot();
      const { channels, botId } = caller;
      if ((input.providerInstanceId === undefined) !== (input.model === undefined)) {
        return yield* invalid("Pass both providerInstanceId and model, or omit both to inherit.");
      }
      const folderNotice =
        input.folders && input.folders.length > 0
          ? ` with folder access to: ${input.folders.join(", ")}`
          : "";
      yield* requireOwnerApproval(channels, caller, {
        actionDescription: `create bot "${input.name}"`,
        title: `Create bot "${input.name}"`,
        message: `Allow ${caller.callerName} to create bot "${input.name}"${folderNotice}?`,
        danger: Boolean(input.folders && input.folders.length > 0),
        approveLabel: "Create",
      });
      const botsService = yield* openbotBots;
      const callerProfile = botsService.list().bots.find((candidate) => candidate.id === botId);
      const modelSelection =
        input.providerInstanceId !== undefined && input.model !== undefined
          ? {
              instanceId: ProviderInstanceId.make(input.providerInstanceId),
              model: input.model,
            }
          : (callerProfile?.modelSelection ?? undefined);
      const created = yield* botsService
        .create({
          name: input.name,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.duties !== undefined ? { duties: input.duties } : {}),
          ...(modelSelection ? { modelSelection } : {}),
          ...(callerProfile ? { runtimeMode: callerProfile.runtimeMode } : {}),
          ...(input.avatarHue !== undefined ? { avatarHue: input.avatarHue } : {}),
          ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
        })
        .pipe(Effect.mapError((failure) => invalid(failure.message)));
      let grantedFolders: string[] = [];
      let skippedFolders: Array<{ path: string; reason: string }> = [];
      if (input.folders && input.folders.length > 0) {
        const resolved = yield* resolveGrantableFolders(channels, {
          existing: [],
          requested: input.folders,
          memberIds: [created.id],
          limit: OPENBOT_BOT_FOLDER_LIMIT,
          workspacePath: created.workspacePath,
        });
        grantedFolders = resolved.folders;
        skippedFolders = resolved.skipped;
        if (resolved.folders.length > 0) {
          const stored = channels.bots.get(created.id);
          if (stored) {
            channels.bots.upsert({ ...stored, additionalFolders: resolved.folders });
            yield* PubSub.publish(channels.events, {
              type: "memberFolders",
              agentIds: [created.id],
            });
          }
        }
      }
      return {
        bot: botView(created),
        grantedFolders,
        skippedFolders,
      };
    }),
  ),
  openbot_read_image: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { workspacePath } = yield* currentThreadCaller();
      if (input.path.includes("\0")) {
        return yield* invalid("Image path contains invalid null byte.");
      }
      const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
      const pathOpt = yield* Effect.serviceOption(Path.Path);
      if (Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
        return yield* invalid("Filesystem services are not available.");
      }
      const fsApi = fsOpt.value;
      const pathApi = pathOpt.value;
      const resolved = pathApi.isAbsolute(input.path)
        ? input.path
        : pathApi.resolve(workspacePath, input.path);
      const canonical = yield* fsApi
        .realPath(resolved)
        .pipe(Effect.mapError(() => invalid(`Image file not found: ${input.path}`)));
      const info = yield* fsApi
        .stat(canonical)
        .pipe(Effect.mapError(() => invalid(`Could not access image file: ${input.path}`)));
      if (info.type !== "File") {
        return yield* invalid(`Path is not a regular file: ${input.path}`);
      }
      const sizeBytes = Number(info.size);
      if (sizeBytes <= 0) {
        return yield* invalid("Image file is empty.");
      }
      if (sizeBytes > MAX_READ_IMAGE_BYTES) {
        return yield* invalid(
          `Image exceeds the ${Math.floor(MAX_READ_IMAGE_BYTES / (1024 * 1024))} MB limit (${sizeBytes} bytes).`,
        );
      }
      const bytes = yield* fsApi
        .readFile(canonical)
        .pipe(Effect.mapError(() => invalid(`Could not read image file: ${input.path}`)));
      const meta = detectImageMetadata(bytes);
      if (!meta) {
        return yield* invalid(
          "Unsupported or corrupt image file. Supported formats: PNG, JPEG, WebP.",
        );
      }
      const includeBase64 = input.includeBase64 !== false;
      return {
        path: canonical,
        mimeType: meta.mimeType,
        sizeBytes: bytes.byteLength,
        width: meta.width,
        height: meta.height,
        ...(includeBase64
          ? {
              image: {
                type: "image" as const,
                mimeType: meta.mimeType,
                data: Buffer.from(bytes).toString("base64"),
              },
            }
          : {}),
      };
    }),
  ),
  openbot_remember: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* currentThreadCaller();
      const { channels, callerId, threadId, inChannel } = caller;
      if (input.site !== undefined && !channels.adminPolicies.policies().browsingMemoryEnabled) {
        return yield* invalid("Browsing memory is disabled by host admin policy.");
      }
      if (caller.isBot) {
        const link = channels.links.byT3Thread(threadId);
        if (inChannel && !link) return yield* invalid("This channel is no longer available.");
        if (link) {
          const channel = currentBotChannel(channels, link);
          if (!channel || link.agentId != callerId)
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
  ...openBotExtraHandlers,
  ...openBotWave2Handlers,
  ...openBotV92Handlers,
});
