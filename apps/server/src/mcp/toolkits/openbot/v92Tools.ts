import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import {
  OpenBotFollowUpItemAction,
  OpenBotFollowUpSource,
  OpenBotFollowUpTopic,
} from "@t3tools/contracts/openbotFollowUps";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { ChannelViewer } from "../../../openbot/AgentAccessStore.ts";
import type { FollowUpViewerContext } from "../../../openbot/BotFollowUps.ts";
import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";

const v92Dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OpenBotChannels,
];

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const resolveCallerContext = Effect.fn("OpenBotV92Tools.resolveCallerContext")(function* () {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const threadScope = yield* McpInvocationContext.requireThreadScope(
    invocation,
    "This OpenBot tool",
  );
  const channels = yield* OpenBotChannels;
  const callerId = threadScope.openbotBotId ?? "code";
  const callerName = channels.bots.get(callerId)?.name ?? "Assistant";
  const threadId = threadScope.thread.threadId;
  const link = channels.links.byT3Thread(threadId);
  const inChannel =
    threadScope.openbotChannel === true ||
    (link !== undefined && channels.service.store.channelForThread(link.openbotThreadId) !== null);
  const activeTurn = channels.activeTurnMeta(threadId);
  const turnId = activeTurn?.turnId ?? threadScope.openbotRunId ?? null;
  const deliveries = turnId !== null ? channels.mailbox.findDeliveriesByTurn(callerId, turnId) : [];
  const inExternalChat =
    channels.externalImBridge.findActiveRun(callerId, threadId) !== null ||
    deliveries.some(
      ({ delivery }) =>
        channels.externalImBridge.statusMessageIdFor(`delivery:${delivery.id}`) !== null ||
        channels.messaging.getInboundRoute(`delivery:${delivery.id}`) !== null ||
        delivery.id.startsWith("messaging:"),
    );
  const channelViewer = yield* ChannelViewer;
  const requesterIds = activeTurn?.requesterIds ?? [];
  const memberId =
    activeTurn?.requesterId ??
    (channelViewer.id && channelViewer.id !== OPENBOT_LOCAL_MEMBER_ID
      ? channelViewer.id
      : OPENBOT_LOCAL_MEMBER_ID);
  const followUpViewer: FollowUpViewerContext = {
    memberId,
    allowedAgentIds: [callerId],
    manageableAgentIds: [callerId],
    isOwner: memberId === OPENBOT_LOCAL_MEMBER_ID && channelViewer.admin,
  };
  return {
    channels,
    callerId,
    callerName,
    threadId,
    inChannel,
    inExternalChat,
    requesterIds,
    followUpViewer,
  };
});

// ── Proactive Follow-Ups MCP Tools ─────────────────────────────────────────────

const FollowUpsListTool = Tool.make("openbot_follow_ups_list", {
  description:
    "List proactive follow-up items, today's top items, proactivity settings, and active proactive assistance offers.",
  parameters: Schema.Struct({
    includeClosed: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "List proactive follow-ups")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FollowUpsCreateTool = Tool.make("openbot_follow_ups_create", {
  description:
    "Create a proactive follow-up item (commitment, waiting, goal, or idea) for the user.",
  parameters: Schema.Struct({
    topic: OpenBotFollowUpTopic,
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(140)),
    reason: Schema.String.check(Schema.isMaxLength(360)),
    evidence: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
    draft: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1200)))),
    dueAt: Schema.optional(Schema.NullOr(Schema.String)),
    source: Schema.optional(OpenBotFollowUpSource),
    pinned: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Create proactive follow-up")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FollowUpsUpdateTool = Tool.make("openbot_follow_ups_update", {
  description:
    "Update an existing follow-up item (done, dismiss, reopen, pin, unpin, unsnooze, accept, or snoozeUntil).",
  parameters: Schema.Struct({
    id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    action: Schema.optional(OpenBotFollowUpItemAction),
    snoozeUntil: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Update proactive follow-up")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// ── Outlook Mail & Calendar Built-in MCP Tools ─────────────────────────────────

const OutlookMailTool = Tool.make("outlook_mail", {
  description:
    "Call a built-in Outlook Mail Microsoft Graph tool: list_folders, list_messages, search_messages, get_message, get_conversation, list_drafts, create_draft, update_draft, delete_draft, move_message, or update_message.",
  parameters: Schema.Struct({
    tool: Schema.Literals([
      "list_folders",
      "list_messages",
      "search_messages",
      "get_message",
      "get_conversation",
      "list_drafts",
      "create_draft",
      "update_draft",
      "delete_draft",
      "move_message",
      "update_message",
    ]),
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Outlook Mail")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendOutlookDraftTool = Tool.make("send_outlook_draft", {
  description:
    "Request owner/admin approval to send an existing Outlook email draft by draftId. The email is only sent once approved.",
  parameters: Schema.Struct({
    draftId: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Send Outlook draft (with approval)")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OutlookCalendarTool = Tool.make("outlook_calendar", {
  description:
    "Call a built-in Outlook Calendar Microsoft Graph tool: list_calendars, list_events, get_event, create_event, update_event, delete_event, respond_to_event, or find_free_busy.",
  parameters: Schema.Struct({
    tool: Schema.Literals([
      "list_calendars",
      "list_events",
      "get_event",
      "create_event",
      "update_event",
      "delete_event",
      "respond_to_event",
      "find_free_busy",
    ]),
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Outlook Calendar")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// ── Save Gmail Attachments to Workspace Tool ───────────────────────────────────

const SaveGmailAttachmentsTool = Tool.make("save_gmail_attachments", {
  description:
    "Download attachments from a Gmail thread or message ID into the agent's workspace (up to 10 files / 50 MB). Not available in external chats.",
  parameters: Schema.Struct({
    gmailId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    subdir: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Save Gmail attachments to workspace")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// ── Google Meet Join & Status MCP Tools ────────────────────────────────────────

const GoogleMeetJoinTool = Tool.make("google_meet_join", {
  description:
    "Join a Google Meet call as a guest using its meeting code or URL (e.g. abc-defg-hij or https://meet.google.com/abc-defg-hij).",
  parameters: Schema.Struct({
    codeOrUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
    guestName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    modelId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Join Google Meet")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleMeetStatusTool = Tool.make("google_meet_status", {
  description: "Check active Google Meet calls and transcription model settings for this agent.",
  parameters: Schema.Struct({
    includeEnded: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Google Meet status")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleMeetLeaveTool = Tool.make("google_meet_leave", {
  description:
    "Leave an active Google Meet call by callId (or leave the current active call for this agent).",
  parameters: Schema.Struct({
    callId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    reason: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: v92Dependencies,
})
  .annotate(Tool.Title, "Leave Google Meet")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OPENBOT_V92_TOOLS = [
  FollowUpsListTool,
  FollowUpsCreateTool,
  FollowUpsUpdateTool,
  OutlookMailTool,
  SendOutlookDraftTool,
  OutlookCalendarTool,
  SaveGmailAttachmentsTool,
  GoogleMeetJoinTool,
  GoogleMeetLeaveTool,
  GoogleMeetStatusTool,
] as const;

const OpenBotV92Toolkit = Toolkit.make(...OPENBOT_V92_TOOLS);

export const openBotV92Handlers = {
  openbot_follow_ups_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, inChannel, inExternalChat, requesterIds, followUpViewer } =
        yield* resolveCallerContext();
      if (inChannel || inExternalChat || requesterIds.length > 1) {
        return yield* invalid(
          "Proactive follow-ups are private to a single user's direct OpenBot chat.",
        );
      }
      const snap = channels.followUps.snapshot(followUpViewer);
      const items =
        input.includeClosed === true
          ? snap.items
          : snap.items.filter((item) => item.state === "open");
      return {
        items,
        today: snap.today,
        settings: snap.settings,
        offers: snap.assistance.offers,
      };
    }),
  ),
  openbot_follow_ups_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId, inChannel, inExternalChat, requesterIds, followUpViewer } =
        yield* resolveCallerContext();
      if (inChannel || inExternalChat || requesterIds.length > 1) {
        return yield* invalid(
          "Proactive follow-ups are private to a single user's direct OpenBot chat.",
        );
      }
      return yield* channels.followUps
        .action(
          {
            _tag: "createItem",
            agentId: callerId,
            topic: input.topic,
            title: input.title,
            reason: input.reason,
            ...(input.evidence !== undefined ? { evidence: input.evidence } : {}),
            ...(input.draft !== undefined ? { draft: input.draft } : {}),
            ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
            ...(input.source !== undefined ? { source: input.source } : {}),
            ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
          },
          followUpViewer,
        )
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  openbot_follow_ups_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, inChannel, inExternalChat, requesterIds, followUpViewer } =
        yield* resolveCallerContext();
      if (inChannel || inExternalChat || requesterIds.length > 1) {
        return yield* invalid(
          "Proactive follow-ups are private to a single user's direct OpenBot chat.",
        );
      }
      if (input.snoozeUntil) {
        return yield* channels.followUps
          .action(
            {
              _tag: "snoozeItem",
              id: input.id,
              until: input.snoozeUntil,
            },
            followUpViewer,
          )
          .pipe(Effect.mapError((err) => failed(err.message)));
      }
      if (!input.action) {
        return yield* invalid("Provide either action or snoozeUntil.");
      }
      return yield* channels.followUps
        .action(
          {
            _tag: "itemAction",
            id: input.id,
            action: input.action,
          },
          followUpViewer,
        )
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  outlook_mail: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      return yield* channels.outlook
        .executeGraphTool({
          app: "mail",
          tool: input.tool,
          args: input.arguments ?? {},
          accountId: input.accountId,
          agentId: callerId,
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  send_outlook_draft: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId, inExternalChat } = yield* resolveCallerContext();
      if (inExternalChat) {
        return yield* invalid("send_outlook_draft cannot be triggered from an external chat.");
      }
      return yield* channels.outlook
        .requestSendDraftApproval({
          agentId: callerId,
          draftId: input.draftId,
          accountId: input.accountId,
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  outlook_calendar: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      return yield* channels.outlook
        .executeGraphTool({
          app: "calendar",
          tool: input.tool,
          args: input.arguments ?? {},
          accountId: input.accountId,
          agentId: callerId,
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  save_gmail_attachments: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId, inExternalChat } = yield* resolveCallerContext();
      if (inExternalChat) {
        return yield* invalid("save_gmail_attachments does not work in external chats.");
      }
      return yield* channels.email
        .action({
          _tag: "saveAttachmentToWorkspace",
          agentId: callerId,
          gmailId: input.gmailId,
          ...(input.subdir !== undefined ? { subdir: input.subdir } : {}),
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  google_meet_join: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId, callerName, threadId } = yield* resolveCallerContext();
      return yield* channels.meet
        .action({
          _tag: "join",
          agentId: callerId,
          codeOrUrl: input.codeOrUrl,
          threadId,
          guestName: input.guestName ?? callerName,
          ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  google_meet_leave: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      let targetCallId = input.callId;
      if (targetCallId) {
        const fetched = yield* channels.meet
          .action({ _tag: "getCall", callId: targetCallId })
          .pipe(Effect.mapError((err) => failed(err.message)));
        if (fetched._tag === "call" && fetched.call.agentId !== callerId) {
          return yield* invalid("Cannot leave a Google Meet call owned by another agent.");
        }
      } else {
        const listed = yield* channels.meet
          .action({ _tag: "listCalls", agentId: callerId, includeEnded: false })
          .pipe(Effect.mapError((err) => failed(err.message)));
        if (listed._tag === "calls") {
          targetCallId = listed.calls[0]?.id;
        }
      }
      if (!targetCallId) {
        return yield* failed("No active Google Meet call found for this agent.");
      }
      return yield* channels.meet
        .action({
          _tag: "leave",
          callId: targetCallId,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  google_meet_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      return yield* channels.meet
        .action({
          _tag: "listCalls",
          agentId: callerId,
          ...(input.includeEnded !== undefined ? { includeEnded: input.includeEnded } : {}),
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof OpenBotV92Toolkit.tools>;
