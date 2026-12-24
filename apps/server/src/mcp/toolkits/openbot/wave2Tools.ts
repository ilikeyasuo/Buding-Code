import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import {
  OpenBotClientBrowserScriptStep,
  OpenBotClientBrowserTarget,
  type OpenBotClientBrowserCommand,
} from "@t3tools/contracts/openbotClientBrowser";
import {
  HEALTH_LIMITS,
  OpenBotHealthGroupBy,
  OpenBotHealthInterval,
  OpenBotHealthMetricType,
  OpenBotHealthWriteEntry,
  OpenBotHealthWriteSample,
  parseHostedServerName,
} from "@t3tools/contracts/openbotMobileBridge";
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
import { GOOGLE_APPS_SEARCH_CALLS } from "../../../openbot/BotGoogleApps.ts";
import {
  SERVER_INSTALL_NEXT,
  prepareHealthReadRequest,
  prepareHealthWriteRequest,
} from "../../../openbot/BotMobileDeviceBridge.ts";
import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";

const EmptyToolInput = Schema.Record(Schema.String, Schema.Never);

const wave2Dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OpenBotChannels,
];

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const resolveCallerContext = Effect.fn("OpenBotWave2Tools.resolveCallerContext")(function* () {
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
  const viewerId = activeTurn?.requesterId ?? null;
  const requesterIds = activeTurn?.requesterIds ?? [];
  const fromRoutineOrWorkflow =
    activeTurn !== null && (activeTurn.source === "routine" || activeTurn.source === "workflow");
  const channelViewer = yield* ChannelViewer;
  const isOrgOwnerOrAdmin =
    viewerId === null ||
    viewerId === OPENBOT_LOCAL_MEMBER_ID ||
    channels.extensions
      .snapshot()
      .orgs.some((org) =>
        org.members.some(
          (member) =>
            member.id === viewerId && (member.role === "owner" || member.role === "admin"),
        ),
      );
  const requestedByOwnerOrAdmin =
    !inChannel &&
    !inExternalChat &&
    !fromRoutineOrWorkflow &&
    invocation.client?.linked !== true &&
    requesterIds.length <= 1 &&
    channelViewer.admin &&
    isOrgOwnerOrAdmin &&
    !deliveries.some(({ delivery }) => delivery.sender.kind !== "user");
  return {
    channels,
    threadId,
    callerId,
    callerName,
    inChannel,
    inExternalChat,
    requestedByOwnerOrAdmin,
    viewerId,
    requesterIds,
    turnId,
    fromRoutineOrWorkflow,
  };
});

// ── Google Apps MCP Tools ──────────────────────────────────────────────────────

const GoogleAppsUsageTool = Tool.make("google_apps_usage", {
  description:
    "Check connected Google Apps accounts (Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, Google Slides), agent permissions, and monthly/daily call allowance.",
  parameters: EmptyToolInput,
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Google Apps usage & status")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailSearchTool = Tool.make("google_gmail_search", {
  description:
    "Search Gmail messages/threads in a connected Google account using Gmail search syntax (e.g. from:, subject:, is:unread). Counts as 10 Google Apps units.",
  parameters: Schema.Struct({
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    maxResults: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Search Gmail")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailReadTool = Tool.make("google_gmail_read", {
  description: "Read a Gmail message or thread by ID from a connected Google account.",
  parameters: Schema.Struct({
    messageId: Schema.optional(TrimmedNonEmptyString),
    threadId: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Read Gmail message")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailDraftTool = Tool.make("google_gmail_draft", {
  description: "Create a Gmail draft in a connected Google account.",
  parameters: Schema.Struct({
    to: TrimmedNonEmptyString,
    subject: Schema.String.check(Schema.isMaxLength(500)),
    body: Schema.String.check(Schema.isMaxLength(50_000)),
    cc: Schema.optional(Schema.String),
    bcc: Schema.optional(Schema.String),
    threadId: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create Gmail draft")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailSendDraftTool = Tool.make("google_gmail_send_draft", {
  description:
    "Send an existing Google Gmail API draft by draftId after explicit owner/admin confirmation with full draft preview and TOCTOU verification. Not available in external chats.",
  parameters: Schema.Struct({
    draftId: TrimmedNonEmptyString,
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Send Gmail draft")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailListDraftsTool = Tool.make("google_gmail_list_drafts", {
  description: "List existing drafts in a connected Gmail account. Counts as 10 Google Apps units.",
  parameters: Schema.Struct({
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    maxResults: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "List Gmail drafts")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailUpdateDraftTool = Tool.make("google_gmail_update_draft", {
  description: "Update an existing Gmail draft by draftId in a connected Google account.",
  parameters: Schema.Struct({
    draftId: TrimmedNonEmptyString,
    to: TrimmedNonEmptyString,
    subject: Schema.String.check(Schema.isMaxLength(500)),
    body: Schema.String.check(Schema.isMaxLength(50_000)),
    cc: Schema.optional(Schema.String),
    bcc: Schema.optional(Schema.String),
    threadId: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Update Gmail draft")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleGmailDeleteDraftTool = Tool.make("google_gmail_delete_draft", {
  description: "Delete an existing Gmail draft by draftId in a connected Google account.",
  parameters: Schema.Struct({
    draftId: TrimmedNonEmptyString,
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Delete Gmail draft")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleCalendarListTool = Tool.make("google_calendar_list", {
  description: "List events from a connected Google Calendar within an optional ISO time range.",
  parameters: Schema.Struct({
    calendarId: Schema.optional(TrimmedNonEmptyString),
    timeMin: Schema.optional(TrimmedNonEmptyString),
    timeMax: Schema.optional(TrimmedNonEmptyString),
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
    maxResults: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "List Google Calendar events")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleCalendarCreateTool = Tool.make("google_calendar_create", {
  description: "Create a new event in a connected Google Calendar.",
  parameters: Schema.Struct({
    calendarId: Schema.optional(TrimmedNonEmptyString),
    summary: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    description: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
    location: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    start: TrimmedNonEmptyString,
    end: TrimmedNonEmptyString,
    attendees: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create Google Calendar event")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleCalendarGetTool = Tool.make("google_calendar_get", {
  description: "Get a single Google Calendar event by eventId.",
  parameters: Schema.Struct({
    eventId: TrimmedNonEmptyString,
    calendarId: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Get Google Calendar event")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleCalendarUpdateTool = Tool.make("google_calendar_update", {
  description: "Update an existing Google Calendar event by eventId.",
  parameters: Schema.Struct({
    eventId: TrimmedNonEmptyString,
    calendarId: Schema.optional(TrimmedNonEmptyString),
    summary: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
    description: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
    location: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    start: Schema.optional(TrimmedNonEmptyString),
    end: Schema.optional(TrimmedNonEmptyString),
    attendees: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Update Google Calendar event")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleCalendarDeleteTool = Tool.make("google_calendar_delete", {
  description: "Delete a Google Calendar event by eventId.",
  parameters: Schema.Struct({
    eventId: TrimmedNonEmptyString,
    calendarId: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Delete Google Calendar event")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleCalendarFreeBusyTool = Tool.make("google_calendar_freebusy", {
  description: "Query free/busy availability across one or more Google Calendars.",
  parameters: Schema.Struct({
    timeMin: TrimmedNonEmptyString,
    timeMax: TrimmedNonEmptyString,
    items: Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
    timeZone: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Query Google Calendar free/busy")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDriveSearchTool = Tool.make("google_drive_search", {
  description: "Search or list files in a connected Google Drive account.",
  parameters: Schema.Struct({
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    pageSize: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Search Google Drive")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDriveReadTool = Tool.make("google_drive_read", {
  description: "Read file metadata (and optionally text content) from Google Drive by fileId.",
  parameters: Schema.Struct({
    fileId: TrimmedNonEmptyString,
    includeContent: Schema.optional(Schema.Boolean),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Read Google Drive file")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDriveCreateTool = Tool.make("google_drive_create", {
  description: "Create a new file or folder metadata entry in Google Drive.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    mimeType: Schema.optional(TrimmedNonEmptyString),
    parents: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(10))),
    description: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create Google Drive file")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDriveUploadTool = Tool.make("google_drive_upload", {
  description: "Upload a file with text content to Google Drive via multipart upload.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    content: Schema.String.check(Schema.isMaxLength(500_000)),
    mimeType: Schema.optional(TrimmedNonEmptyString),
    parents: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(10))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Upload Google Drive file")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDriveExportTool = Tool.make("google_drive_export", {
  description:
    "Export a Google Workspace document from Drive in a requested MIME type (e.g. text/plain, text/csv, text/markdown).",
  parameters: Schema.Struct({
    fileId: TrimmedNonEmptyString,
    mimeType: TrimmedNonEmptyString,
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Export Google Drive file")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDocsGetTool = Tool.make("google_docs_get", {
  description: "Read a Google Docs document by documentId via Google Docs API v1.",
  parameters: Schema.Struct({
    documentId: TrimmedNonEmptyString,
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Read Google Doc")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDocsCreateTool = Tool.make("google_docs_create", {
  description: "Create a new Google Docs document with a title via Google Docs API v1.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create Google Doc")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDocsAppendTool = Tool.make("google_docs_append", {
  description: "Append text to the end of a Google Docs document via Google Docs API v1.",
  parameters: Schema.Struct({
    documentId: TrimmedNonEmptyString,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
    segmentId: Schema.optional(TrimmedNonEmptyString),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Append to Google Doc")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleDocsBatchUpdateTool = Tool.make("google_docs_batch_update", {
  description:
    "Apply one or more Google Docs API v1 batchUpdate requests (insertText, replaceAllText, formatting, etc.) to a document.",
  parameters: Schema.Struct({
    documentId: TrimmedNonEmptyString,
    requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
    writeControl: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Batch update Google Doc")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSheetsGetTool = Tool.make("google_sheets_get", {
  description:
    "Get spreadsheet metadata (sheet names, properties, optional grid data) via Google Sheets API v4.",
  parameters: Schema.Struct({
    spreadsheetId: TrimmedNonEmptyString,
    ranges: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(50))),
    includeGridData: Schema.optional(Schema.Boolean),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Get Google Sheet")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSheetsReadRangeTool = Tool.make("google_sheets_read_range", {
  description:
    "Read cell values from an A1 range (e.g. Sheet1!A1:D20) in a Google Sheet via Google Sheets API v4.",
  parameters: Schema.Struct({
    spreadsheetId: TrimmedNonEmptyString,
    range: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    valueRenderOption: Schema.optional(
      Schema.Literals(["FORMATTED_VALUE", "UNFORMATTED_VALUE", "FORMULA"]),
    ),
    majorDimension: Schema.optional(Schema.Literals(["ROWS", "COLUMNS"])),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Read Google Sheet range")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSheetsWriteRangeTool = Tool.make("google_sheets_write_range", {
  description: "Write cell values to an A1 range in a Google Sheet via Google Sheets API v4.",
  parameters: Schema.Struct({
    spreadsheetId: TrimmedNonEmptyString,
    range: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    values: Schema.Array(Schema.Array(Schema.Unknown)).check(Schema.isMinLength(1)),
    valueInputOption: Schema.optional(Schema.Literals(["RAW", "USER_ENTERED"])),
    majorDimension: Schema.optional(Schema.Literals(["ROWS", "COLUMNS"])),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Write Google Sheet range")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSheetsAppendRowsTool = Tool.make("google_sheets_append_rows", {
  description: "Append rows to a range/table in a Google Sheet via Google Sheets API v4.",
  parameters: Schema.Struct({
    spreadsheetId: TrimmedNonEmptyString,
    range: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    values: Schema.Array(Schema.Array(Schema.Unknown)).check(Schema.isMinLength(1)),
    valueInputOption: Schema.optional(Schema.Literals(["RAW", "USER_ENTERED"])),
    insertDataOption: Schema.optional(Schema.Literals(["OVERWRITE", "INSERT_ROWS"])),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Append Google Sheet rows")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSheetsCreateTool = Tool.make("google_sheets_create", {
  description:
    "Create a new Google Sheets spreadsheet with a title and optional sheet tab names via Google Sheets API v4.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    sheets: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(50))),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create Google Sheet")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSlidesGetTool = Tool.make("google_slides_get", {
  description: "Read a Google Slides presentation by presentationId via Google Slides API v1.",
  parameters: Schema.Struct({
    presentationId: TrimmedNonEmptyString,
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Read Google Slides")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSlidesCreateTool = Tool.make("google_slides_create", {
  description: "Create a new Google Slides presentation with a title via Google Slides API v1.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create Google Slides")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GoogleSlidesBatchUpdateTool = Tool.make("google_slides_batch_update", {
  description:
    "Apply one or more Google Slides API v1 batchUpdate requests (createSlide, insertText, createShape, replaceAllText, etc.) to a presentation.",
  parameters: Schema.Struct({
    presentationId: TrimmedNonEmptyString,
    requests: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
    writeControl: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    accountId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Batch update Google Slides")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// ── Client-Browser Hub MCP Tools ───────────────────────────────────────────────

const ClientBrowserListTabsTool = Tool.make("client_browser_list_tabs", {
  description:
    "List shared Chrome tabs from the user's connected OpenBot browser extension. Pass live=true to query Chrome directly for fresh tabs.",
  parameters: Schema.Struct({
    live: Schema.optional(Schema.Boolean),
    chromeKey: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "List shared Chrome tabs")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserOpenTool = Tool.make("client_browser_open", {
  description: "Open a URL in a new tab in the user's shared Chrome browser.",
  parameters: Schema.Struct({
    url: TrimmedNonEmptyString,
    chromeKey: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Open URL in shared Chrome")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserSnapshotTool = Tool.make("client_browser_snapshot", {
  description: "Capture an accessibility/DOM snapshot of a shared Chrome tab.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Snapshot shared Chrome tab")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserScreenshotTool = Tool.make("client_browser_screenshot", {
  description: "Capture a screenshot of a shared Chrome tab.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Screenshot shared Chrome tab")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserNavigateTool = Tool.make("client_browser_navigate", {
  description:
    "Navigate a shared Chrome tab to a URL or history direction (back, forward, reload).",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    url: Schema.optional(TrimmedNonEmptyString),
    direction: Schema.optional(Schema.Literals(["back", "forward", "reload"])),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Navigate shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserClickTool = Tool.make("client_browser_click", {
  description: "Click an element in a shared Chrome tab by ref, css selector, text, or x/y point.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    target: OpenBotClientBrowserTarget,
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Click in shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserTypeTool = Tool.make("client_browser_type", {
  description: "Type text into an element in a shared Chrome tab.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    target: OpenBotClientBrowserTarget,
    text: Schema.String,
    submit: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Type into shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserPressTool = Tool.make("client_browser_press", {
  description: "Send a key press to a shared Chrome tab.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    key: TrimmedNonEmptyString,
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Press key in shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserScrollTool = Tool.make("client_browser_scroll", {
  description: "Scroll a shared Chrome tab by deltaX/deltaY pixels.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    deltaX: Schema.optional(Schema.Number),
    deltaY: Schema.optional(Schema.Number),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Scroll shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserWaitForTool = Tool.make("client_browser_wait_for", {
  description: "Wait for text or a millisecond delay in a shared Chrome tab.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    text: Schema.optional(TrimmedNonEmptyString),
    ms: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 30_000 }))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Wait in shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserCloseTabTool = Tool.make("client_browser_close_tab", {
  description: "Close a shared Chrome tab.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Close shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientBrowserRunScriptTool = Tool.make("client_browser_run_script", {
  description:
    "Run a sequence of 1 to 200 browser steps (navigate, click, type, press, scroll, wait_for, snapshot) on a shared Chrome tab in a single roundtrip, optionally returning a final snapshot.",
  parameters: Schema.Struct({
    tabId: TrimmedNonEmptyString,
    steps: Schema.Array(OpenBotClientBrowserScriptStep).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200),
    ),
    stopOnError: Schema.optional(Schema.Boolean),
    finalSnapshot: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Run script on shared Chrome tab")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// ── Server Install Command & Mobile Device Bridge MCP Tools ────────────────────

const CreateServerInstallCommandTool = Tool.make("create_server_install_command", {
  description:
    "Make a one-time command that installs OpenBot as a server on a Linux computer or VPS, signed in to the user's account. Requires explicit owner approval and a server name (6 to 32 characters). Works once for 15 minutes: never save, log, or share it.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isMinLength(6), Schema.isMaxLength(32)),
    label: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    expiresInMinutes: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 30 })),
    ),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Create server install command")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RequestLocationTool = Tool.make("request_location", {
  description:
    'Ask the user for their current location when the request needs where they are, such as places near them or local weather. This computer\'s location is not theirs. Result: "shared" with latitude, longitude, accuracyMeters and capturedAt, or with a typed place; "declined"; or "expired". Not in a channel or an external chat.',
  parameters: Schema.Struct({
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Request user location")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadHealthTool = Tool.make("read_health", {
  description: [
    "Read the user's Apple Health data on their iPhone when the request needs it. The user allows it on the phone.",
    "Units: steps count; distance m; activeEnergy, dietaryEnergy kcal; heartRate, restingHeartRate bpm; heartRateVariability ms; sleep, mindfulMinutes min; weight kg; bodyFat %; water mL; caffeine mg; protein, carbohydrates, fat g.",
    `You get a sum, or average, min and max, for each period; sleep minutes by stage; up to ${HEALTH_LIMITS.workouts} workouts. At most ${HEALTH_LIMITS.values} values (types other than workouts × periods) and ${HEALTH_LIMITS.rangeDays} days.`,
    'Result: "shared" with data and noData; "declined"; or "expired". Not in a channel or an external chat.',
  ].join(" "),
  parameters: Schema.Struct({
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
    types: Schema.Array(OpenBotHealthMetricType).check(Schema.isMinLength(1)),
    start: Schema.optional(TrimmedNonEmptyString),
    end: Schema.optional(TrimmedNonEmptyString),
    interval: Schema.optional(OpenBotHealthInterval),
    startDate: Schema.optional(TrimmedNonEmptyString),
    endDate: Schema.optional(TrimmedNonEmptyString),
    groupBy: Schema.optional(OpenBotHealthGroupBy),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Read Apple Health data")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WriteHealthTool = Tool.make("write_health", {
  description: [
    "Save entries in the user's Apple Health on their iPhone when the user asks you to log something. The user allows it on the phone.",
    "value in the units of read_health; start defaults to now. sleep, mindfulMinutes and workouts need start and end, at most 24 hours apart; workouts need activity. No future times.",
    'Result: "saved" with a status for each entry (saved, denied, failed); "declined"; or "expired". Not in a channel or an external chat.',
  ].join(" "),
  parameters: Schema.Struct({
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
    entries: Schema.optional(
      Schema.Array(OpenBotHealthWriteEntry).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(HEALTH_LIMITS.writeEntries),
      ),
    ),
    samples: Schema.optional(
      Schema.Array(OpenBotHealthWriteSample).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(HEALTH_LIMITS.writeEntries),
      ),
    ),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: wave2Dependencies,
})
  .annotate(Tool.Title, "Write Apple Health samples")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OPENBOT_WAVE2_TOOLS = [
  GoogleAppsUsageTool,
  GoogleGmailSearchTool,
  GoogleGmailReadTool,
  GoogleGmailDraftTool,
  GoogleGmailSendDraftTool,
  GoogleGmailListDraftsTool,
  GoogleGmailUpdateDraftTool,
  GoogleGmailDeleteDraftTool,
  GoogleCalendarListTool,
  GoogleCalendarCreateTool,
  GoogleCalendarGetTool,
  GoogleCalendarUpdateTool,
  GoogleCalendarDeleteTool,
  GoogleCalendarFreeBusyTool,
  GoogleDriveSearchTool,
  GoogleDriveReadTool,
  GoogleDriveCreateTool,
  GoogleDriveUploadTool,
  GoogleDriveExportTool,
  GoogleDocsGetTool,
  GoogleDocsCreateTool,
  GoogleDocsAppendTool,
  GoogleDocsBatchUpdateTool,
  GoogleSheetsGetTool,
  GoogleSheetsReadRangeTool,
  GoogleSheetsWriteRangeTool,
  GoogleSheetsAppendRowsTool,
  GoogleSheetsCreateTool,
  GoogleSlidesGetTool,
  GoogleSlidesCreateTool,
  GoogleSlidesBatchUpdateTool,
  ClientBrowserListTabsTool,
  ClientBrowserOpenTool,
  ClientBrowserSnapshotTool,
  ClientBrowserScreenshotTool,
  ClientBrowserNavigateTool,
  ClientBrowserClickTool,
  ClientBrowserTypeTool,
  ClientBrowserPressTool,
  ClientBrowserScrollTool,
  ClientBrowserWaitForTool,
  ClientBrowserCloseTabTool,
  ClientBrowserRunScriptTool,
  CreateServerInstallCommandTool,
  RequestLocationTool,
  ReadHealthTool,
  WriteHealthTool,
] as const;

const OpenBotWave2Toolkit = Toolkit.make(...OPENBOT_WAVE2_TOOLS);

const resolveSingleClientBrowserRequester = Effect.fn(
  "OpenBotWave2Tools.resolveSingleClientBrowserRequester",
)(function* () {
  const ctx = yield* resolveCallerContext();
  if (ctx.inChannel) {
    return yield* refused("Shared Chrome tabs are not available in multi-member channels.");
  }
  if (ctx.inExternalChat) {
    return yield* refused("Shared Chrome tabs are not available in external chats.");
  }
  if (ctx.requesterIds.length > 1) {
    return yield* refused(
      "Shared Chrome tabs are not available when multiple people are in the same turn.",
    );
  }
  const memberId = ctx.viewerId ?? OPENBOT_LOCAL_MEMBER_ID;
  return { ...ctx, memberId };
});

const runBrowserTabCommand = Effect.fn("OpenBotWave2Tools.runBrowserTabCommand")(function* (
  tabId: string,
  buildCommand: (rawTabId: string) => OpenBotClientBrowserCommand,
  options?: { readonly autoSnapshot?: boolean },
) {
  const { channels, callerId, callerName, memberId } = yield* resolveSingleClientBrowserRequester();
  const resolved = channels.clientBrowser.resolveTabTarget(tabId, memberId);
  if (!resolved) {
    return yield* invalid("The Chrome tab is not shared now. Call client_browser_list_tabs.");
  }
  if (options?.autoSnapshot) {
    return yield* channels.clientBrowser
      .executeWithAutoSnapshot({
        sessionId: resolved.session.sessionId,
        memberId: resolved.session.memberId,
        agentId: callerId,
        agentName: callerName,
        command: buildCommand(resolved.rawTabId),
        snapshot: true,
      })
      .pipe(Effect.mapError((error) => failed(error.message)));
  }
  return yield* channels.clientBrowser
    .requestCommand({
      sessionId: resolved.session.sessionId,
      memberId: resolved.session.memberId,
      agentId: callerId,
      agentName: callerName,
      command: buildCommand(resolved.rawTabId),
    })
    .pipe(Effect.mapError((error) => failed(error.message)));
});

const sanitizeHeaderValue = (value: string): string => value.replace(/[\r\n\0]+/gu, " ").trim();

const hasHeaderControlChars = (value: string | undefined): boolean =>
  value !== undefined && /[\r\n\0]/u.test(value);

const validateClientBrowserUrl = (raw: string): string | null => {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "Only http:// and https:// URLs are allowed in shared Chrome.";
    }
    return null;
  } catch {
    return "Invalid URL. Provide a valid http:// or https:// URL.";
  }
};

const buildRawRfc2822Email = (input: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly cc?: string;
  readonly bcc?: string;
}): string => {
  const headers = [
    `To: ${sanitizeHeaderValue(input.to)}`,
    ...(input.cc ? [`Cc: ${sanitizeHeaderValue(input.cc)}`] : []),
    ...(input.bcc ? [`Bcc: ${sanitizeHeaderValue(input.bcc)}`] : []),
    `Subject: ${sanitizeHeaderValue(input.subject)}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    input.body,
  ];
  return Buffer.from(headers.join("\r\n"), "utf8").toString("base64url");
};

export const openBotWave2Handlers = {
  google_apps_usage: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const snap = channels.googleApps.snapshot();
      const agentPolicy = snap.agentPolicies.find((p) => p.agentId === callerId) ?? null;
      return {
        accounts: snap.accounts,
        usage: snap.usage,
        agentPolicy,
        stopCard: snap.stopCard,
      };
    }),
  ),
  google_gmail_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const params = new URLSearchParams({
        maxResults: String(input.maxResults ?? 20),
        ...(input.query ? { q: input.query } : {}),
      });
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "gmail",
          url: `https://gmail.googleapis.com/gmail/v1/users/me/threads?${params.toString()}`,
          calls: GOOGLE_APPS_SEARCH_CALLS,
          agentId: callerId,
          permission: "read",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_gmail_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      if (!input.messageId && !input.threadId) {
        return yield* invalid("Provide messageId or threadId.");
      }
      const { channels, callerId } = yield* resolveCallerContext();
      const url = input.threadId
        ? `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(input.threadId)}`
        : `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(input.messageId!)}`;
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "gmail",
          url,
          calls: 1,
          agentId: callerId,
          permission: "read",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_gmail_draft: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (
        hasHeaderControlChars(input.to) ||
        hasHeaderControlChars(input.subject) ||
        hasHeaderControlChars(input.cc) ||
        hasHeaderControlChars(input.bcc)
      ) {
        return yield* invalid("Email headers must not contain CR/LF line breaks.");
      }
      const { channels, callerId } = yield* resolveCallerContext();
      const raw = buildRawRfc2822Email({
        to: input.to,
        subject: input.subject,
        body: input.body,
        ...(input.cc ? { cc: input.cc } : {}),
        ...(input.bcc ? { bcc: input.bcc } : {}),
      });
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "gmail",
          method: "POST",
          url: "https://gmail.googleapis.com/gmail/v1/users/me/drafts",
          body: {
            message: {
              raw,
              ...(input.threadId ? { threadId: input.threadId } : {}),
            },
          },
          calls: 1,
          agentId: callerId,
          permission: "write",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, draft: res.data };
    }),
  ),
  google_gmail_send_draft: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId, callerName, threadId, inExternalChat, requestedByOwnerOrAdmin } =
        yield* resolveCallerContext();
      if (inExternalChat) {
        return yield* refused(
          "google_gmail_send_draft does not work in an external chat. Ask the user in OpenBot.",
        );
      }
      if (!requestedByOwnerOrAdmin) {
        return yield* refused("Only an owner or administrator can approve sending a Gmail draft.");
      }
      const draft = yield* channels.googleApps
        .findGmailDraft({
          draftId: input.draftId,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!draft) {
        return yield* invalid(
          "No signed-in Gmail account has a draft with this id. Use the draft id that create_draft returned.",
        );
      }
      const headerLines = [
        ...(draft.from ? [`From: ${draft.from}`] : []),
        ...(draft.to ? [`To: ${draft.to}`] : []),
        ...(draft.cc ? [`Cc: ${draft.cc}`] : []),
        ...(draft.bcc ? [`Bcc: ${draft.bcc}`] : []),
        `Subject: ${draft.subject || "(no subject)"}`,
        ...(draft.attachments.length > 0 ? [`Attachments: ${draft.attachments.join(", ")}`] : []),
      ];
      const bodyText = draft.textBody
        ? `${draft.body}\n\nPlain text version:\n${draft.textBody}`
        : draft.body;
      const preview = `${headerLines.join("\n")}\n\n${bodyText}${draft.bodyCut ? "\n\n[truncated]" : ""}`;
      const decision = yield* channels.askUi
        .requestInput({
          kind: "ask_ui",
          agentId: callerId,
          agentName: callerName,
          threadId,
          title: "Send Gmail draft?",
          message: `Allow ${callerName} to send this Gmail draft?`,
          preview,
          danger: true,
          actions: [
            { id: "confirm", label: "Send draft", style: "danger" },
            { id: "cancel", label: "Cancel", style: "secondary" },
          ],
        })
        .pipe(Effect.mapError((error) => refused(error.message)));
      if (decision.status !== "answered" || decision.actionId !== "confirm") {
        return { ok: false, cancelled: true, status: decision.status };
      }
      const res = yield* channels.googleApps
        .sendGmailDraft({
          draft,
          agentId: callerId,
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return {
        ok: true,
        sent: true,
        accountId: res.accountId,
        messageId: res.messageId,
        threadId: res.threadId,
      };
    }),
  ),
  google_gmail_list_drafts: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .gmailListDrafts({
          agentId: callerId,
          ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
          ...(input.query ? { query: input.query } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_gmail_update_draft: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (
        hasHeaderControlChars(input.to) ||
        hasHeaderControlChars(input.subject) ||
        hasHeaderControlChars(input.cc) ||
        hasHeaderControlChars(input.bcc)
      ) {
        return yield* invalid("Email headers must not contain CR/LF line breaks.");
      }
      const { channels, callerId } = yield* resolveCallerContext();
      const raw = buildRawRfc2822Email({
        to: input.to,
        subject: input.subject,
        body: input.body,
        ...(input.cc ? { cc: input.cc } : {}),
        ...(input.bcc ? { bcc: input.bcc } : {}),
      });
      const res = yield* channels.googleApps
        .gmailUpdateDraft({
          draftId: input.draftId,
          raw,
          agentId: callerId,
          ...(input.threadId ? { threadId: input.threadId } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, draft: res.data };
    }),
  ),
  google_gmail_delete_draft: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .gmailDeleteDraft({
          draftId: input.draftId,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, deleted: true, accountId: res.accountId, draftId: input.draftId };
    }),
  ),
  google_calendar_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const calendarId = encodeURIComponent(input.calendarId ?? "primary");
      const params = new URLSearchParams({
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: String(input.maxResults ?? 25),
        ...(input.timeMin ? { timeMin: input.timeMin } : {}),
        ...(input.timeMax ? { timeMax: input.timeMax } : {}),
        ...(input.query ? { q: input.query } : {}),
      });
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "calendar",
          url: `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events?${params.toString()}`,
          calls: 1,
          agentId: callerId,
          permission: "read",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_calendar_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const calendarId = encodeURIComponent(input.calendarId ?? "primary");
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "calendar",
          method: "POST",
          url: `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`,
          body: {
            summary: input.summary,
            ...(input.description ? { description: input.description } : {}),
            ...(input.location ? { location: input.location } : {}),
            start: { dateTime: input.start },
            end: { dateTime: input.end },
            ...(input.attendees && input.attendees.length > 0
              ? { attendees: input.attendees.map((email) => ({ email })) }
              : {}),
          },
          calls: 1,
          agentId: callerId,
          permission: "write",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, event: res.data };
    }),
  ),
  google_calendar_get: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .calendarGetEvent({
          eventId: input.eventId,
          agentId: callerId,
          ...(input.calendarId ? { calendarId: input.calendarId } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, event: res.data };
    }),
  ),
  google_calendar_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const patch: Record<string, unknown> = {};
      if (input.summary !== undefined) patch.summary = input.summary;
      if (input.description !== undefined) patch.description = input.description;
      if (input.location !== undefined) patch.location = input.location;
      if (input.start !== undefined) patch.start = { dateTime: input.start };
      if (input.end !== undefined) patch.end = { dateTime: input.end };
      if (input.attendees !== undefined) {
        patch.attendees = input.attendees.map((email) => ({ email }));
      }
      const res = yield* channels.googleApps
        .calendarUpdateEvent({
          eventId: input.eventId,
          patch,
          agentId: callerId,
          ...(input.calendarId ? { calendarId: input.calendarId } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, event: res.data };
    }),
  ),
  google_calendar_delete: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .calendarDeleteEvent({
          eventId: input.eventId,
          agentId: callerId,
          ...(input.calendarId ? { calendarId: input.calendarId } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, deleted: true, accountId: res.accountId, eventId: input.eventId };
    }),
  ),
  google_calendar_freebusy: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .calendarFreeBusy({
          timeMin: input.timeMin,
          timeMax: input.timeMax,
          items: input.items,
          agentId: callerId,
          ...(input.timeZone ? { timeZone: input.timeZone } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_drive_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const params = new URLSearchParams({
        pageSize: String(input.pageSize ?? 25),
        fields: "files(id,name,mimeType,modifiedTime,webViewLink,size)",
        ...(input.query ? { q: input.query } : {}),
      });
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "drive",
          url: `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
          calls: 1,
          agentId: callerId,
          permission: "read",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_drive_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const fileId = encodeURIComponent(input.fileId);
      const url = input.includeContent
        ? `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`
        : `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,name,mimeType,modifiedTime,webViewLink,size,description`;
      const res = yield* channels.googleApps
        .googleApiRequest({
          app: "drive",
          url,
          calls: 1,
          agentId: callerId,
          permission: "read",
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) {
        return { ok: false, error: res.error, stopCard: res.stopCard };
      }
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_drive_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .driveCreateFile({
          name: input.name,
          agentId: callerId,
          ...(input.mimeType ? { mimeType: input.mimeType } : {}),
          ...(input.parents ? { parents: input.parents } : {}),
          ...(input.description ? { description: input.description } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, file: res.data };
    }),
  ),
  google_drive_upload: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .driveUploadFile({
          name: input.name,
          content: input.content,
          agentId: callerId,
          ...(input.mimeType ? { mimeType: input.mimeType } : {}),
          ...(input.parents ? { parents: input.parents } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, file: res.data };
    }),
  ),
  google_drive_export: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .driveExportFile({
          fileId: input.fileId,
          mimeType: input.mimeType,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_docs_get: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .docsGetDocument({
          documentId: input.documentId,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, document: res.data };
    }),
  ),
  google_docs_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .docsCreateDocument({
          title: input.title,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, document: res.data };
    }),
  ),
  google_docs_append: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .docsAppendDocument({
          documentId: input.documentId,
          text: input.text,
          agentId: callerId,
          ...(input.segmentId ? { segmentId: input.segmentId } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_docs_batch_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .docsBatchUpdate({
          documentId: input.documentId,
          requests: input.requests,
          agentId: callerId,
          ...(input.writeControl ? { writeControl: input.writeControl } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_sheets_get: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .sheetsGetSpreadsheet({
          spreadsheetId: input.spreadsheetId,
          agentId: callerId,
          ...(input.ranges ? { ranges: input.ranges } : {}),
          ...(input.includeGridData !== undefined
            ? { includeGridData: input.includeGridData }
            : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, spreadsheet: res.data };
    }),
  ),
  google_sheets_read_range: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .sheetsReadRange({
          spreadsheetId: input.spreadsheetId,
          range: input.range,
          agentId: callerId,
          ...(input.valueRenderOption ? { valueRenderOption: input.valueRenderOption } : {}),
          ...(input.majorDimension ? { majorDimension: input.majorDimension } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_sheets_write_range: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .sheetsWriteRange({
          spreadsheetId: input.spreadsheetId,
          range: input.range,
          values: input.values,
          agentId: callerId,
          ...(input.valueInputOption ? { valueInputOption: input.valueInputOption } : {}),
          ...(input.majorDimension ? { majorDimension: input.majorDimension } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_sheets_append_rows: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .sheetsAppendRows({
          spreadsheetId: input.spreadsheetId,
          range: input.range,
          values: input.values,
          agentId: callerId,
          ...(input.valueInputOption ? { valueInputOption: input.valueInputOption } : {}),
          ...(input.insertDataOption ? { insertDataOption: input.insertDataOption } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),
  google_sheets_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .sheetsCreateSpreadsheet({
          title: input.title,
          agentId: callerId,
          ...(input.sheets ? { sheets: input.sheets } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, spreadsheet: res.data };
    }),
  ),
  google_slides_get: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .slidesGetPresentation({
          presentationId: input.presentationId,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, presentation: res.data };
    }),
  ),
  google_slides_create: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .slidesCreatePresentation({
          title: input.title,
          agentId: callerId,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, presentation: res.data };
    }),
  ),
  google_slides_batch_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { channels, callerId } = yield* resolveCallerContext();
      const res = yield* channels.googleApps
        .slidesBatchUpdate({
          presentationId: input.presentationId,
          requests: input.requests,
          agentId: callerId,
          ...(input.writeControl ? { writeControl: input.writeControl } : {}),
          ...(input.accountId ? { accountId: input.accountId } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
      if (!res.ok) return { ok: false, error: res.error, stopCard: res.stopCard };
      return { ok: true, accountId: res.accountId, result: res.data };
    }),
  ),

  // Client-Browser Hub handlers
  client_browser_list_tabs: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const ctx = yield* resolveCallerContext();
      if (ctx.inChannel || ctx.inExternalChat || ctx.requesterIds.length > 1) {
        return { tabs: [] };
      }
      const memberId = ctx.viewerId ?? OPENBOT_LOCAL_MEMBER_ID;
      if (input.live === true) {
        const live = yield* ctx.channels.clientBrowser
          .requestCommand({
            memberId,
            ...(input.chromeKey ? { chromeKey: input.chromeKey } : {}),
            agentId: ctx.callerId,
            agentName: ctx.callerName,
            command: { kind: "list_tabs" },
          })
          .pipe(Effect.mapError((error) => failed(error.message)));
        return { tabs: ctx.channels.clientBrowser.sharedTabs(memberId), live };
      }
      return { tabs: ctx.channels.clientBrowser.sharedTabs(memberId) };
    }),
  ),
  client_browser_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const urlError = validateClientBrowserUrl(input.url);
      if (urlError !== null) {
        return yield* invalid(urlError);
      }
      const { channels, callerId, callerName, memberId } =
        yield* resolveSingleClientBrowserRequester();
      return yield* channels.clientBrowser
        .executeWithAutoSnapshot({
          memberId,
          ...(input.chromeKey ? { chromeKey: input.chromeKey } : {}),
          agentId: callerId,
          agentName: callerName,
          command: { kind: "open", url: input.url },
          snapshot: true,
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
    }),
  ),
  client_browser_snapshot: McpToolAccess.readsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({ kind: "snapshot", tabId: rawTabId })),
  ),
  client_browser_screenshot: McpToolAccess.readsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({ kind: "screenshot", tabId: rawTabId })),
  ),
  client_browser_navigate: McpToolAccess.actsAsCaller((input) => {
    if (!input.url && !input.direction) {
      return Effect.fail(invalid("client_browser_navigate needs url or direction."));
    }
    if (input.url !== undefined) {
      const urlError = validateClientBrowserUrl(input.url);
      if (urlError !== null) {
        return Effect.fail(invalid(urlError));
      }
    }
    return runBrowserTabCommand(
      input.tabId,
      (rawTabId) => ({
        kind: "navigate",
        tabId: rawTabId,
        ...(input.url ? { url: input.url } : {}),
        ...(input.direction ? { direction: input.direction } : {}),
      }),
      { autoSnapshot: true },
    );
  }),
  client_browser_click: McpToolAccess.actsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({
      kind: "click",
      tabId: rawTabId,
      target: input.target,
    })),
  ),
  client_browser_type: McpToolAccess.actsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({
      kind: "type",
      tabId: rawTabId,
      target: input.target,
      text: input.text,
      ...(input.submit !== undefined ? { submit: input.submit } : {}),
    })),
  ),
  client_browser_press: McpToolAccess.actsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({
      kind: "press",
      tabId: rawTabId,
      key: input.key,
    })),
  ),
  client_browser_scroll: McpToolAccess.actsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({
      kind: "scroll",
      tabId: rawTabId,
      deltaX: input.deltaX ?? 0,
      deltaY: input.deltaY ?? 0,
    })),
  ),
  client_browser_wait_for: McpToolAccess.actsAsCaller((input) => {
    if (input.text === undefined && input.ms === undefined) {
      return Effect.fail(invalid("client_browser_wait_for needs text or ms."));
    }
    return runBrowserTabCommand(
      input.tabId,
      (rawTabId) => ({
        kind: "wait_for",
        tabId: rawTabId,
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.ms !== undefined ? { ms: input.ms } : {}),
      }),
      { autoSnapshot: input.text !== undefined },
    );
  }),
  client_browser_close_tab: McpToolAccess.actsAsCaller((input) =>
    runBrowserTabCommand(input.tabId, (rawTabId) => ({ kind: "close_tab", tabId: rawTabId })),
  ),
  client_browser_run_script: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      for (const [index, step] of input.steps.entries()) {
        if (step.action === "navigate" && step.url !== undefined) {
          const urlError = validateClientBrowserUrl(step.url);
          if (urlError !== null) {
            return yield* invalid(`steps[${index}]: ${urlError}`);
          }
        }
      }
      const { channels, callerId, callerName, memberId } =
        yield* resolveSingleClientBrowserRequester();
      const resolved = channels.clientBrowser.resolveTabTarget(input.tabId, memberId);
      if (!resolved) {
        return yield* invalid("The Chrome tab is not shared now. Call client_browser_list_tabs.");
      }
      return yield* channels.clientBrowser
        .runScript({
          sessionId: resolved.session.sessionId,
          memberId: resolved.session.memberId,
          agentId: callerId,
          agentName: callerName,
          tabId: resolved.rawTabId,
          steps: [...input.steps],
          ...(input.stopOnError !== undefined ? { stopOnError: input.stopOnError } : {}),
          ...(input.finalSnapshot !== undefined ? { finalSnapshot: input.finalSnapshot } : {}),
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
    }),
  ),

  // Server Install Command & Mobile Device Bridge handlers
  create_server_install_command: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const {
        channels,
        callerId,
        callerName,
        threadId,
        viewerId,
        requesterIds,
        inChannel,
        inExternalChat,
        fromRoutineOrWorkflow,
      } = yield* resolveCallerContext();
      const name = parseHostedServerName(input.name);
      if (!name) {
        return yield* invalid("Use a server name of 6 to 32 characters, with letters or digits.");
      }
      if (inExternalChat) {
        return yield* refused(
          "Only a person's message, in your OpenBot chat or a thread they opened, can ask for an install command.",
        );
      }
      if (inChannel) {
        return yield* refused("create_server_install_command is not allowed in channels.");
      }
      if (fromRoutineOrWorkflow) {
        return yield* refused(
          "Only a person's message, in your OpenBot chat or a thread they opened, can ask for an install command.",
        );
      }
      if (requesterIds.length > 1) {
        return yield* refused("Only the server owner can request a server install command.");
      }
      const channelViewer = yield* ChannelViewer;
      if (!channelViewer.admin) {
        return yield* refused(
          "Only the server owner or an administrator can create a server install command.",
        );
      }
      if (viewerId !== null && viewerId !== OPENBOT_LOCAL_MEMBER_ID) {
        const isOwnerOrAdmin = channels.extensions
          .snapshot()
          .orgs.some((org) =>
            org.members.some(
              (member) =>
                member.id === viewerId && (member.role === "owner" || member.role === "admin"),
            ),
          );
        if (!isOwnerOrAdmin) {
          return yield* refused(
            "Only the server owner or an administrator can create a server install command.",
          );
        }
      }
      if (!channels.safeMode.isOperationAllowed("manage")) {
        return yield* refused("Server is in safe mode; cannot mint install commands.");
      }
      const previewOrigin = yield* channels.mobileBridge
        .resolveInstallBaseUrl()
        .pipe(Effect.orElseSucceed(() => channels.mobileBridge.installBaseUrl()));
      const decision = yield* channels.askUi
        .requestInput({
          kind: "ask_ui",
          agentId: callerId,
          agentName: callerName,
          threadId,
          title: `Create server install command for ${name}?`,
          message: `Allow ${callerName} to generate a one-time server install command for "${name}"? Only the server owner can approve this action.`,
          danger: true,
          preview: `curl -fsSL '${previewOrigin}/api/openbot/mobile-bridge/install' | sh -s -- --token <one-time code> --name '${name.replaceAll("'", "'\\''")}'`,
          actions: [
            { id: "approve_server_install", label: "Allow", style: "danger" },
            { id: "decline_server_install", label: "Not now", style: "secondary" },
          ],
        })
        .pipe(Effect.mapError((error) => refused(error.message)));
      if (decision.status === "expired" || decision.status === "skipped") {
        return {
          status: "cancelled",
          next: "Nobody answered the card, so OpenBot made no command. Do not install OpenBot another way.",
        };
      }
      if (decision.actionId !== "approve_server_install") {
        return {
          status: "declined",
          next: "The user selected Not now. Do not install OpenBot another way, and do not ask again for this server.",
        };
      }
      const issued = yield* channels.mobileBridge
        .createServerInstallCommand({
          name,
          requireRemote: true,
          ...(input.label ? { label: input.label } : {}),
          ...(input.expiresInMinutes !== undefined
            ? { expiresInMinutes: input.expiresInMinutes }
            : {}),
        })
        .pipe(Effect.mapError((error) => refused(error.message)));
      return {
        ...issued,
        next: SERVER_INSTALL_NEXT,
      };
    }),
  ),
  request_location: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const {
        channels,
        callerId,
        callerName,
        threadId,
        viewerId,
        turnId,
        inChannel,
        inExternalChat,
      } = yield* resolveCallerContext();
      if (inExternalChat) {
        return yield* invalid(
          "request_location does not work in an external chat. Ask the person for a place in your answer.",
        );
      }
      if (inChannel) {
        return yield* invalid(
          "request_location does not work in a channel, because all members read it. Ask the person for a place in your answer.",
        );
      }
      return yield* channels.mobileBridge
        .enqueueRequest({
          kind: "location",
          agentId: callerId,
          agentName: callerName,
          threadId,
          viewerId,
          turnId,
          reason: input.reason,
        })
        .pipe(Effect.mapError((error) => failed(error.message)));
    }),
  ),
  read_health: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const {
        channels,
        callerId,
        callerName,
        threadId,
        viewerId,
        turnId,
        inChannel,
        inExternalChat,
      } = yield* resolveCallerContext();
      if (inExternalChat) {
        return yield* invalid(
          "read_health does not work in an external chat. Ask the person for the values in your answer.",
        );
      }
      if (inChannel) {
        return yield* invalid(
          "read_health does not work in a channel, because all members read it. Ask the person for the values in your answer.",
        );
      }
      const prepared = prepareHealthReadRequest({
        types: [...input.types],
        ...(input.start !== undefined ? { start: input.start } : {}),
        ...(input.end !== undefined ? { end: input.end } : {}),
        ...(input.interval !== undefined ? { interval: input.interval } : {}),
        ...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
        ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
        ...(input.groupBy !== undefined ? { groupBy: input.groupBy } : {}),
      });
      if (!prepared.ok) {
        return yield* invalid(`${prepared.error}\nCorrect the arguments and retry.`);
      }
      return yield* channels.mobileBridge
        .enqueueRequest({
          kind: "health_read",
          agentId: callerId,
          agentName: callerName,
          threadId,
          viewerId,
          turnId,
          reason: input.reason,
          healthRead: prepared.spec,
          healthReadRequest: prepared.request,
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
  write_health: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const {
        channels,
        callerId,
        callerName,
        threadId,
        viewerId,
        turnId,
        inChannel,
        inExternalChat,
      } = yield* resolveCallerContext();
      if (inExternalChat) {
        return yield* invalid(
          "write_health does not work in an external chat. Ask the person for the values in your answer.",
        );
      }
      if (inChannel) {
        return yield* invalid(
          "write_health does not work in a channel, because all members read it. Ask the person for the values in your answer.",
        );
      }
      const prepared = prepareHealthWriteRequest({
        ...(input.entries !== undefined ? { entries: input.entries } : {}),
        ...(input.samples !== undefined ? { samples: input.samples } : {}),
      });
      if (!prepared.ok) {
        return yield* invalid(`${prepared.error}\nCorrect the arguments and retry.`);
      }
      return yield* channels.mobileBridge
        .enqueueRequest({
          kind: "health_write",
          agentId: callerId,
          agentName: callerName,
          threadId,
          viewerId,
          turnId,
          reason: input.reason,
          healthWrite: prepared.spec,
          healthWriteRequest: prepared.request,
        })
        .pipe(Effect.mapError((err) => failed(err.message)));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof OpenBotWave2Toolkit.tools>;
