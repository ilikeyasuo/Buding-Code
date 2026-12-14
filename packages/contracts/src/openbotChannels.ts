import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ChatAttachment, PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "./chatAttachment.ts";

/**
 * OpenBot channels on the wire. The shapes follow OpenBot's `ipc-chat-channels` so the vendored
 * channel layer's values pass through unchanged; fields the clients never read are left out.
 */

export const OPENBOT_CHANNEL_NAME_MAX_LENGTH = 80;
export const OPENBOT_CHANNEL_TITLE_MAX_LENGTH = 120;
export const OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH = 32_000;
export const OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH = 100_000;
/** The error OpenBot stops a task with when members kept handing it to each other. */
export const OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR =
  "The automatic assignment limit was reached. Continue or reassign this task.";
/** The id OpenBot gives the person when no team account is signed in; T3 is single-user. */
export const OPENBOT_LOCAL_MEMBER_ID = "local";

export const OpenBotChannelMember = Schema.Struct({ agentId: TrimmedNonEmptyString });
export type OpenBotChannelMember = typeof OpenBotChannelMember.Type;

export const OpenBotChannelIcon = Schema.Struct({ name: Schema.String, hue: Schema.Number });
export type OpenBotChannelIcon = typeof OpenBotChannelIcon.Type;

export const OpenBotChannelBrowser = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("members") }),
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("member"), agentId: TrimmedNonEmptyString }),
]);
export type OpenBotChannelBrowser = typeof OpenBotChannelBrowser.Type;

export const OpenBotChannelDraft = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_CHANNEL_NAME_MAX_LENGTH)),
  title: Schema.String.check(Schema.isMaxLength(OPENBOT_CHANNEL_TITLE_MAX_LENGTH)),
  instructions: Schema.String.check(Schema.isMaxLength(OPENBOT_CHANNEL_INSTRUCTIONS_MAX_LENGTH)),
  members: Schema.Array(OpenBotChannelMember),
  leadAgentId: Schema.NullOr(TrimmedNonEmptyString),
  isolated: Schema.optional(Schema.Boolean),
  browser: Schema.optional(OpenBotChannelBrowser),
  icon: Schema.optional(Schema.NullOr(OpenBotChannelIcon)),
});
export type OpenBotChannelDraft = typeof OpenBotChannelDraft.Type;

export const OpenBotChannel = Schema.Struct({
  ...OpenBotChannelDraft.fields,
  name: Schema.String,
  id: Schema.String,
  archived: Schema.Boolean,
  revision: Schema.Number,
  createdAt: Schema.String,
  imageUrl: Schema.optional(Schema.NullOr(Schema.String)),
  /** Host folders every member may change, as OpenBot mounts them. */
  folders: Schema.optional(Schema.Array(Schema.String)),
});
export type OpenBotChannel = typeof OpenBotChannel.Type;

export const OpenBotMessageStatus = Schema.Literals([
  "streaming",
  "completed",
  "failed",
  "interrupted",
]);
export type OpenBotMessageStatus = typeof OpenBotMessageStatus.Type;

export const OpenBotChannelAuthorKind = Schema.Literals(["member", "agent", "coordinator"]);
export type OpenBotChannelAuthorKind = typeof OpenBotChannelAuthorKind.Type;

export const OpenBotChannelPreview = Schema.Struct({
  authorName: Schema.String,
  author: Schema.optional(Schema.Struct({ kind: OpenBotChannelAuthorKind, id: Schema.String })),
  status: Schema.optional(OpenBotMessageStatus),
  text: Schema.String,
  at: Schema.String,
});
export type OpenBotChannelPreview = typeof OpenBotChannelPreview.Type;

/** The T3 thread a member works the channel in. */
export const OpenBotChannelThread = Schema.Struct({
  agentId: Schema.String,
  threadId: Schema.String,
});
export type OpenBotChannelThread = typeof OpenBotChannelThread.Type;

export const OpenBotChannelSummary = Schema.Struct({
  ...OpenBotChannel.fields,
  unreadCount: Schema.Number,
  activeTasks: Schema.Number,
  openTasks: Schema.optional(Schema.Number),
  lastMessage: Schema.NullOr(OpenBotChannelPreview),
  threads: Schema.optional(Schema.Array(OpenBotChannelThread)),
});
export type OpenBotChannelSummary = typeof OpenBotChannelSummary.Type;

export const OPENBOT_FOLDER_NAME_MAX_LENGTH = 40;
export const OPENBOT_FOLDER_LEVELS = 3;
const sidebarId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const sidebarName = TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_FOLDER_NAME_MAX_LENGTH));
export const OpenBotSidebarLayout = Schema.Struct({
  /** Monotonic host revision shared by connected clients. */
  revision: Schema.Int,
  /** Host folders, with no parent for top-level folders. */
  sections: Schema.Array(
    Schema.Struct({ id: sidebarId, name: sidebarName, parentId: Schema.optionalKey(sidebarId) }),
  ),
  /** Tree order including the built-in people and unassigned sections. */
  order: Schema.Array(sidebarId),
  /** Bot and channel IDs share OpenBot's assignment namespace. */
  agentAssignments: Schema.Record(Schema.String, sidebarId),
  /** Manual order of chats within their sections. */
  agentOrder: Schema.Array(sidebarId),
});
export type OpenBotSidebarLayout = typeof OpenBotSidebarLayout.Type;

const sidebarAssignment = { agentId: sidebarId, sectionId: Schema.NullOr(sidebarId) };
export const OpenBotSidebarAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("create"),
    name: sidebarName,
    parentId: Schema.optionalKey(sidebarId),
    agentId: Schema.optionalKey(sidebarId),
  }),
  Schema.Struct({ type: Schema.Literal("rename"), sectionId: sidebarId, name: sidebarName }),
  Schema.Struct({ type: Schema.Literal("delete"), sectionId: sidebarId }),
  Schema.Struct({
    type: Schema.Literal("move"),
    sectionId: sidebarId,
    direction: Schema.Literals(["up", "down"]),
    steps: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(102)),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("nest"),
    sectionId: sidebarId,
    parentId: Schema.NullOr(sidebarId),
    beforeSectionId: Schema.NullOr(sidebarId),
  }),
  Schema.Struct({ type: Schema.Literal("assign"), ...sidebarAssignment }),
  Schema.Struct({
    type: Schema.Literal("move-agent"),
    ...sidebarAssignment,
    beforeAgentId: Schema.NullOr(sidebarId),
  }),
]);
export type OpenBotSidebarAction = typeof OpenBotSidebarAction.Type;

const sidebarPin = Schema.Struct({
  kind: Schema.Literals(["agent", "channel"]),
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type OpenBotSidebarPin = typeof sidebarPin.Type;
const pinLists = {
  /** Global pins in the order chosen by this member. */
  items: Schema.Array(sidebarPin).check(Schema.isMaxLength(1000)),
  /** Folder pins remain independent of the global list. */
  folderItems: Schema.Array(sidebarPin).check(Schema.isMaxLength(1000)),
};
export const OpenBotSidebarPins = Schema.Struct({
  ...pinLists,
  /** Null until this member has saved or imported pins on this host. */
  updatedAt: Schema.NullOr(Schema.String),
});
export type OpenBotSidebarPins = typeof OpenBotSidebarPins.Type;
export const OpenBotSidebarPinChange = Schema.Struct({
  /** Import once or change one item without overwriting other devices' edits. */
  change: Schema.Union([
    Schema.TaggedStruct("seed", pinLists),
    Schema.TaggedStruct("set", {
      item: sidebarPin,
      folder: Schema.Boolean,
      pinned: Schema.Boolean,
    }),
    Schema.TaggedStruct("move", { item: sidebarPin, target: sidebarPin }),
  ]),
});
export type OpenBotSidebarPinChange = typeof OpenBotSidebarPinChange.Type;

export const OpenBotChannelList = Schema.Struct({
  channels: Schema.Array(OpenBotChannelSummary),
});
export type OpenBotChannelList = typeof OpenBotChannelList.Type;

export const OpenBotAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.Number,
  kind: Schema.Literals(["image", "file"]),
  mimeType: Schema.String,
  previewKind: Schema.Literals(["image", "pdf", "text", "none"]),
  previewUrl: Schema.NullOr(Schema.String),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
});
export type OpenBotAttachment = typeof OpenBotAttachment.Type;

export const OpenBotConversationMessage = Schema.Struct({
  id: Schema.String,
  turnId: Schema.optional(Schema.String),
  author: Schema.Literals(["user", "assistant", "agent", "system"]),
  text: Schema.String,
  createdAt: Schema.String,
  status: OpenBotMessageStatus,
  itemType: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Literals(["user", "assistant", "agent", "system", "routine"])),
  senderAgentId: Schema.optional(Schema.String),
  replyToMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  attachments: Schema.optional(Schema.Array(OpenBotAttachment)),
});
export type OpenBotConversationMessage = typeof OpenBotConversationMessage.Type;

export const OpenBotChannelMessage = Schema.Struct({
  /** Whether this member message belongs to the authenticated viewer. */
  own: Schema.optional(Schema.Boolean),
  id: Schema.String,
  channelId: Schema.String,
  sequence: Schema.Number,
  author: Schema.Struct({ kind: OpenBotChannelAuthorKind, id: Schema.String, name: Schema.String }),
  taskId: Schema.NullOr(Schema.String),
  superseded: Schema.Boolean,
  message: OpenBotConversationMessage,
});
export type OpenBotChannelMessage = typeof OpenBotChannelMessage.Type;

export function isOwnOpenBotMessage(entry: OpenBotChannelMessage): boolean {
  // Older hosts had a single local author.
  return entry.author.kind == "member" && (entry.own ?? entry.author.id == OPENBOT_LOCAL_MEMBER_ID);
}

export const OpenBotChannelTaskState = Schema.Literals([
  "queued",
  "running",
  "waiting",
  "paused",
  "completed",
  "failed",
  "cancelled",
]);
export type OpenBotChannelTaskState = typeof OpenBotChannelTaskState.Type;

export const OpenBotChannelTask = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  parentTaskId: Schema.NullOr(Schema.String),
  rootTaskId: Schema.String,
  ownerAgentId: Schema.NullOr(Schema.String),
  requestMessageId: Schema.String,
  instruction: Schema.String,
  expectedResult: Schema.String,
  dependencies: Schema.Array(Schema.String),
  /** Dependencies the parent has already read when it resumes. */
  seenDependencies: Schema.optional(Schema.Array(Schema.String)),
  resources: Schema.Array(Schema.String),
  state: OpenBotChannelTaskState,
  revision: Schema.Number,
  assignmentCount: Schema.Number,
  error: Schema.NullOr(Schema.String),
});
export type OpenBotChannelTask = typeof OpenBotChannelTask.Type;

/** Why a task has not started; OpenBot shows one line per wait above the composer. */
export const OpenBotChannelTaskWait = Schema.Struct({
  taskId: Schema.String,
  agentId: Schema.String,
  reason: Schema.Literals(["agent-busy", "channel-full", "resource", "agent-working"]),
  channelId: Schema.optional(Schema.String),
  channelName: Schema.optional(Schema.String),
  workingAgentIds: Schema.optional(Schema.Array(Schema.String)),
  resource: Schema.optional(Schema.Literals(["browser", "folder"])),
  folderName: Schema.optional(Schema.String),
  holderAgentId: Schema.optional(Schema.String),
});
export type OpenBotChannelTaskWait = typeof OpenBotChannelTaskWait.Type;

export const OpenBotChannelPage = Schema.Struct({
  channel: OpenBotChannel,
  messages: Schema.Array(OpenBotChannelMessage),
  tasks: Schema.Array(OpenBotChannelTask),
  olderCursor: Schema.NullOr(Schema.Number),
  throughSequence: Schema.Number,
  olderCount: Schema.optional(Schema.Number),
  oldestAt: Schema.optional(Schema.String),
  waits: Schema.optional(Schema.Array(OpenBotChannelTaskWait)),
  startingTaskIds: Schema.optional(Schema.Array(Schema.String)),
});
export type OpenBotChannelPage = typeof OpenBotChannelPage.Type;

const isActiveTask = (task: OpenBotChannelPage["tasks"][number] | undefined) =>
  task?.state === "queued" || task?.state === "running" || task?.state === "waiting";

const OPEN_TASK_STATES = new Set<OpenBotChannelTaskState>(["queued", "running", "waiting"]);

/** Item types OpenBot shows in a reply that are not its answer. */
const NOT_ANSWER_ITEM_TYPES = new Set([
  "commentary",
  "question_prompt",
  "plan",
  "subagents",
  "routine_quiet_answer",
]);

/** OpenBot's `isAgentAnswer`: what a bot said as its reply, not a note or a question. */
const isOpenBotAgentAnswer = (message: OpenBotConversationMessage): boolean =>
  message.author === "assistant" &&
  !NOT_ANSWER_ITEM_TYPES.has(message.itemType ?? "") &&
  message.text.trim().length > 0;

/**
 * OpenBot's `followDictatedChannelReply`: nothing yet while the dictated message's task works,
 * then the answer to read aloud, or null when the task ended without one.
 */
export const openBotDictatedReply = (
  page: Pick<OpenBotChannelPage, "messages" | "tasks">,
  sentMessageId: string,
): { readonly answer: OpenBotChannelMessage | null } | null => {
  const sent = page.messages.find((entry) => entry.id == sentMessageId);
  const task = sent?.taskId ? page.tasks.find((entry) => entry.id == sent.taskId) : undefined;
  if (!sent || !task || OPEN_TASK_STATES.has(task.state)) return null;
  const answer = page.messages.findLast(
    (entry) =>
      entry.sequence > sent.sequence &&
      entry.taskId == task.id &&
      !entry.superseded &&
      entry.author.kind == "agent" &&
      isOpenBotAgentAnswer(entry.message),
  );
  return { answer: answer?.message.status == "completed" ? answer : null };
};

/**
 * The bots a channel shows as working, as OpenBot's `channelWorkers`: owners of running or
 * starting tasks, bots still writing, and the lead while it picks who answers a request.
 */
export const openBotChannelWorkerIds = (page: OpenBotChannelPage): string[] => {
  const ids = new Set<string>();
  const active = new Set<string>();
  const starting = new Set(page.startingTaskIds);
  for (const task of page.tasks) {
    if (task.state === "running" && task.ownerAgentId) ids.add(task.ownerAgentId);
    if (starting.has(task.id) && task.ownerAgentId) ids.add(task.ownerAgentId);
    if (isActiveTask(task)) active.add(task.id);
  }
  for (const entry of page.messages)
    if (
      entry.message.status === "streaming" &&
      entry.author.kind !== "member" &&
      (entry.taskId === null || active.has(entry.taskId))
    )
      ids.add(entry.author.id);
  const lead = page.channel.leadAgentId;
  if (
    lead &&
    page.tasks.some(
      (task) => !task.ownerAgentId && (task.state === "queued" || task.state === "waiting"),
    )
  )
    ids.add(lead);
  return [...ids];
};

/** The top task of each run still going, which Stop stops; OpenBot's `activeChannelRuns`. */
export const openBotChannelActiveRuns = (page: OpenBotChannelPage): string[] => {
  if (page.channel.archived) return [];
  const byId = new Map(page.tasks.map((task) => [task.id, task]));
  const activeParent = (task: OpenBotChannelPage["tasks"][number]) => {
    const parent = task.parentTaskId ? byId.get(task.parentTaskId) : undefined;
    return isActiveTask(parent) ? parent : undefined;
  };
  const runs = new Set<string>();
  for (const task of page.tasks) {
    if (!isActiveTask(task)) continue;
    let top = task;
    for (let parent = activeParent(top); parent; parent = activeParent(top)) top = parent;
    runs.add(top.id);
  }
  return [...runs];
};

export const OpenBotChannelRef = Schema.Struct({ channelId: TrimmedNonEmptyString });
export type OpenBotChannelRef = typeof OpenBotChannelRef.Type;

export const OpenBotChannelOlderInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  beforeSequence: Schema.Number,
});
export type OpenBotChannelOlderInput = typeof OpenBotChannelOlderInput.Type;

/** No `channelId` creates a channel; with one, the draft replaces that channel's settings. */
export const OpenBotChannelSaveInput = Schema.Struct({
  channelId: Schema.optional(TrimmedNonEmptyString),
  draft: OpenBotChannelDraft,
});
export type OpenBotChannelSaveInput = typeof OpenBotChannelSaveInput.Type;

export const OpenBotChannelSendInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  text: Schema.String.check(Schema.isMaxLength(OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH)),
  /** Null leaves routing to OpenBot: mentions in the text, then the lead. */
  recipientAgentId: Schema.NullOr(TrimmedNonEmptyString),
  replyToMessageId: Schema.NullOr(TrimmedNonEmptyString),
  /** Uploads to send with the message; the server claims them for the channel. */
  attachments: Schema.Array(ChatAttachment).check(
    Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
  ),
});
export type OpenBotChannelSendInput = typeof OpenBotChannelSendInput.Type;

export const OPENBOT_CHANNEL_MEMORY_MAX_LENGTH = 500;

/** Something the members keep about the channel: learned by a bot, or written by a person. */
export const OpenBotChannelMemory = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  origin: Schema.Literals(["automatic", "manual"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotChannelMemory = typeof OpenBotChannelMemory.Type;

export const OpenBotChannelMemories = Schema.Struct({
  memories: Schema.Array(OpenBotChannelMemory),
});
export type OpenBotChannelMemories = typeof OpenBotChannelMemories.Type;

const MemoryText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(OPENBOT_CHANNEL_MEMORY_MAX_LENGTH),
);

export const OpenBotChannelMemoryInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  change: Schema.Union([
    Schema.TaggedStruct("create", { text: MemoryText }),
    Schema.TaggedStruct("update", { memoryId: TrimmedNonEmptyString, text: MemoryText }),
    Schema.TaggedStruct("delete", { memoryId: TrimmedNonEmptyString }),
    Schema.TaggedStruct("clear", {}),
  ]),
});
export type OpenBotChannelMemoryInput = typeof OpenBotChannelMemoryInput.Type;

export const OPENBOT_CHANNEL_FOLDER_LIMIT = 8;
const OPENBOT_CHANNEL_FOLDER_PATH_MAX_LENGTH = 4096;

export const OpenBotChannelFolder = Schema.Struct({
  path: TrimmedNonEmptyString,
  found: Schema.Boolean,
});
export type OpenBotChannelFolder = typeof OpenBotChannelFolder.Type;

export const OpenBotChannelFolderList = Schema.Struct({
  folders: Schema.Array(OpenBotChannelFolder),
});
export type OpenBotChannelFolderList = typeof OpenBotChannelFolderList.Type;

export const OpenBotChannelFolderRefusal = Schema.Literals(["protected", "missing", "limit"]);
export type OpenBotChannelFolderRefusal = typeof OpenBotChannelFolderRefusal.Type;

export const OpenBotChannelFolderChange = Schema.Union([
  Schema.TaggedStruct("added", {
    path: TrimmedNonEmptyString,
    replaced: Schema.Array(TrimmedNonEmptyString),
    list: OpenBotChannelFolderList,
  }),
  Schema.TaggedStruct("removed", {
    path: TrimmedNonEmptyString,
    list: OpenBotChannelFolderList,
  }),
  Schema.TaggedStruct("covered", {
    path: TrimmedNonEmptyString,
    folder: TrimmedNonEmptyString,
    list: OpenBotChannelFolderList,
  }),
  Schema.TaggedStruct("refused", {
    path: TrimmedNonEmptyString,
    refusal: OpenBotChannelFolderRefusal,
    list: OpenBotChannelFolderList,
  }),
]);
export type OpenBotChannelFolderChange = typeof OpenBotChannelFolderChange.Type;

const FolderPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(OPENBOT_CHANNEL_FOLDER_PATH_MAX_LENGTH),
);

export const OpenBotChannelFolderInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  change: Schema.Union([
    Schema.TaggedStruct("add", { path: FolderPath }),
    Schema.TaggedStruct("remove", { path: FolderPath }),
  ]),
});
export type OpenBotChannelFolderInput = typeof OpenBotChannelFolderInput.Type;

export const OPENBOT_ROUTINE_NAME_MAX_LENGTH = 120;
export const OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH = 4000;
export const OPENBOT_ROUTINE_CRON_MAX_LENGTH = 120;

export const OpenBotRoutineIntervalUnit = Schema.Literals(["minutes", "hours", "days"]);
export type OpenBotRoutineIntervalUnit = typeof OpenBotRoutineIntervalUnit.Type;

export const OpenBotRoutineDaySelection = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("every-day") }),
  Schema.Struct({ kind: Schema.Literal("days-of-week"), days: Schema.Array(Schema.Number) }),
  Schema.Struct({ kind: Schema.Literal("days-of-month"), days: Schema.Array(Schema.Number) }),
]);
export type OpenBotRoutineDaySelection = typeof OpenBotRoutineDaySelection.Type;

export const OpenBotRoutineTimeSelection = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("at-time"), time: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("every"),
    amount: Schema.Number,
    unit: Schema.Literals(["minutes", "hours"]),
  }),
]);
export type OpenBotRoutineTimeSelection = typeof OpenBotRoutineTimeSelection.Type;

export const OpenBotRoutineSchedule = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("hourly"), minute: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("daily"), time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("weekdays"), time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("weekly"), weekday: Schema.Number, time: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("monthly"), day: Schema.Number, time: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("interval"),
    amount: Schema.Number,
    unit: OpenBotRoutineIntervalUnit,
    anchorAt: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("advanced"),
    months: Schema.Array(Schema.Number),
    days: OpenBotRoutineDaySelection,
    time: OpenBotRoutineTimeSelection,
  }),
  Schema.Struct({
    kind: Schema.Literal("custom"),
    expression: TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_ROUTINE_CRON_MAX_LENGTH)),
  }),
  Schema.Struct({ kind: Schema.Literal("once"), date: Schema.String, time: Schema.String }),
]);
export type OpenBotRoutineSchedule = typeof OpenBotRoutineSchedule.Type;

export const OpenBotRoutineLimitPolicy = Schema.Literals(["wait", "skip"]);
export type OpenBotRoutineLimitPolicy = typeof OpenBotRoutineLimitPolicy.Type;

export const OpenBotRoutineMissedPolicy = Schema.Literals(["skip", "run-once"]);
export type OpenBotRoutineMissedPolicy = typeof OpenBotRoutineMissedPolicy.Type;

export const OpenBotRoutineTrigger = Schema.Struct({
  id: Schema.String,
  routineId: Schema.String,
  schedule: OpenBotRoutineSchedule,
  nextRunAt: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotRoutineTrigger = typeof OpenBotRoutineTrigger.Type;

export const OpenBotChannelRoutine = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  name: Schema.String,
  instruction: Schema.String,
  active: Schema.Boolean,
  timezone: Schema.String,
  trigger: OpenBotRoutineTrigger,
  limitPolicy: Schema.optional(OpenBotRoutineLimitPolicy),
  missedPolicy: Schema.optional(OpenBotRoutineMissedPolicy),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotChannelRoutine = typeof OpenBotChannelRoutine.Type;

export const OpenBotChannelRoutineList = Schema.Struct({
  routines: Schema.Array(OpenBotChannelRoutine),
  timezone: Schema.String,
});
export type OpenBotChannelRoutineList = typeof OpenBotChannelRoutineList.Type;

export const OpenBotChannelRoutineRunStatus = Schema.Literals([
  "queued",
  "running",
  "needs-attention",
  "succeeded",
  "failed",
  "cancelled",
]);
export type OpenBotChannelRoutineRunStatus = typeof OpenBotChannelRoutineRunStatus.Type;

export const OpenBotChannelRoutineRun = Schema.Struct({
  id: Schema.String,
  routineId: Schema.String,
  channelId: Schema.String,
  triggerId: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["scheduled", "manual"]),
  source: Schema.optional(Schema.Literals(["test", "script", "webhook"])),
  scheduledFor: Schema.String,
  routineName: Schema.String,
  instruction: Schema.String,
  requestMessageId: Schema.NullOr(Schema.String),
  status: OpenBotChannelRoutineRunStatus,
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotChannelRoutineRun = typeof OpenBotChannelRoutineRun.Type;

export const OpenBotChannelRoutineRunsInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  routineId: TrimmedNonEmptyString,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type OpenBotChannelRoutineRunsInput = typeof OpenBotChannelRoutineRunsInput.Type;

export const OpenBotChannelRoutineRuns = Schema.Struct({
  runs: Schema.Array(OpenBotChannelRoutineRun),
});
export type OpenBotChannelRoutineRuns = typeof OpenBotChannelRoutineRuns.Type;

const RoutineName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(OPENBOT_ROUTINE_NAME_MAX_LENGTH),
);
const RoutineInstruction = TrimmedNonEmptyString.check(
  Schema.isMaxLength(OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH),
);

export const OpenBotChannelRoutineInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  change: Schema.Union([
    Schema.TaggedStruct("create", {
      name: RoutineName,
      instruction: RoutineInstruction,
      active: Schema.Boolean,
      timezone: Schema.optional(TrimmedNonEmptyString),
      schedule: OpenBotRoutineSchedule,
      limitPolicy: Schema.optional(OpenBotRoutineLimitPolicy),
      missedPolicy: Schema.optional(OpenBotRoutineMissedPolicy),
    }),
    Schema.TaggedStruct("update", {
      routineId: TrimmedNonEmptyString,
      name: Schema.optional(RoutineName),
      instruction: Schema.optional(RoutineInstruction),
      active: Schema.optional(Schema.Boolean),
      schedule: Schema.optional(OpenBotRoutineSchedule),
      limitPolicy: Schema.optional(OpenBotRoutineLimitPolicy),
      missedPolicy: Schema.optional(OpenBotRoutineMissedPolicy),
    }),
    Schema.TaggedStruct("delete", { routineId: TrimmedNonEmptyString }),
    Schema.TaggedStruct("test", { routineId: TrimmedNonEmptyString }),
  ]),
});
export type OpenBotChannelRoutineInput = typeof OpenBotChannelRoutineInput.Type;

/** A channel picture is stored as a T3 attachment; its `imageUrl` names it with this prefix. */
export const OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX = "t3-attachment:";
/** Clients shrink a picture before sending it; this bounds the encoded bytes. */
const OPENBOT_CHANNEL_IMAGE_MAX_BASE64_LENGTH = 2_000_000;

export const OpenBotChannelImageInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  /** Null removes the picture. */
  image: Schema.NullOr(
    Schema.Struct({
      mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp"]),
      base64: Schema.String.check(Schema.isMaxLength(OPENBOT_CHANNEL_IMAGE_MAX_BASE64_LENGTH)),
    }),
  ),
});
export type OpenBotChannelImageInput = typeof OpenBotChannelImageInput.Type;

/** Start every bot over, ask their threads to compact, or erase the channel's history. */
export const OpenBotChannelContextAction = Schema.Literals([
  "new-conversation",
  "compact",
  "delete-history",
]);
export type OpenBotChannelContextAction = typeof OpenBotChannelContextAction.Type;

export const OpenBotChannelContextInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  action: OpenBotChannelContextAction,
});
export type OpenBotChannelContextInput = typeof OpenBotChannelContextInput.Type;

export const OpenBotChannelTaskAction = Schema.Literals(["stop", "resume", "reassign", "cancel"]);
export type OpenBotChannelTaskAction = typeof OpenBotChannelTaskAction.Type;

export const OpenBotChannelTaskInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  taskId: TrimmedNonEmptyString,
  action: OpenBotChannelTaskAction,
  recipientAgentId: Schema.NullOr(TrimmedNonEmptyString),
});
export type OpenBotChannelTaskInput = typeof OpenBotChannelTaskInput.Type;

export const OpenBotChannelReadInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  throughSequence: Schema.Number,
});
export type OpenBotChannelReadInput = typeof OpenBotChannelReadInput.Type;

export const OpenBotChannelMessageRef = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  messageId: TrimmedNonEmptyString,
});
export type OpenBotChannelMessageRef = typeof OpenBotChannelMessageRef.Type;

export const OpenBotChannelErrorReason = Schema.Literals(["not-found", "refused", "failed"]);
export type OpenBotChannelErrorReason = typeof OpenBotChannelErrorReason.Type;

export class OpenBotChannelError extends Schema.TaggedError<OpenBotChannelError>()(
  "OpenBotChannelError",
  { reason: OpenBotChannelErrorReason, message: Schema.String },
) {}
