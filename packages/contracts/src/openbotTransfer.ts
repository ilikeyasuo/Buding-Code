import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const OPENBOT_TRANSFER_PART_BYTES = 512 * 1024;
const id = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const key = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u),
);

export const OpenBotTransferAgentSummary = Schema.Struct({
  id,
  name: Schema.String,
  title: Schema.String,
  routineCount: NonNegativeInt,
  memoryCount: NonNegativeInt,
  fileCount: NonNegativeInt,
  fileBytes: NonNegativeInt,
});
export type OpenBotTransferAgentSummary = typeof OpenBotTransferAgentSummary.Type;

export const OpenBotTransferPreviewAgent = Schema.Struct({
  key,
  name: Schema.String,
  title: Schema.String,
  memoryCount: NonNegativeInt,
  routineCount: NonNegativeInt,
  fileCount: NonNegativeInt,
  fileBytes: NonNegativeInt,
  nameExists: Schema.Boolean,
});
export type OpenBotTransferPreviewAgent = typeof OpenBotTransferPreviewAgent.Type;

export const OpenBotTransferPreviewChannel = Schema.Struct({
  key,
  name: Schema.String,
  title: Schema.String,
  memberKeys: Schema.Array(key),
  leadKey: Schema.NullOr(key),
  memoryCount: NonNegativeInt,
  routineCount: NonNegativeInt,
  messageCount: Schema.optional(NonNegativeInt),
});
export type OpenBotTransferPreviewChannel = typeof OpenBotTransferPreviewChannel.Type;

export const OpenBotTransferAction = Schema.Union([
  Schema.TaggedStruct("summary", {}),
  Schema.TaggedStruct("export", {
    agentIds: Schema.Array(id).check(Schema.isMaxLength(500)),
    includeFiles: Schema.Boolean,
    includeChannels: Schema.Boolean,
    includeChannelMessages: Schema.optional(Schema.Boolean),
    includeHistory: Schema.optional(Schema.Boolean),
    includeWorkflows: Schema.Boolean,
    includeSettings: Schema.Boolean,
    includeServerPreferences: Schema.optional(Schema.Boolean),
  }),
  Schema.TaggedStruct("downloadPart", {
    token: id,
    offset: NonNegativeInt,
    length: PositiveInt,
  }),
  Schema.TaggedStruct("uploadOpen", {
    size: PositiveInt,
  }),
  Schema.TaggedStruct("uploadPart", {
    uploadId: id,
    offset: NonNegativeInt,
    bytes: Schema.Uint8ArrayFromBase64.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(OPENBOT_TRANSFER_PART_BYTES),
    ),
  }),
  Schema.TaggedStruct("preview", {
    uploadId: id,
  }),
  Schema.TaggedStruct("discard", {
    token: id,
  }),
  Schema.TaggedStruct("apply", {
    token: id,
    agentKeys: Schema.Array(key).check(Schema.isMaxLength(500)),
    channelKeys: Schema.Array(key).check(Schema.isMaxLength(200)),
    includeChannelMessages: Schema.optional(Schema.Boolean),
    includeHistory: Schema.optional(Schema.Boolean),
    includeWorkflows: Schema.Boolean,
    includeSettings: Schema.Boolean,
    includeServerPreferences: Schema.optional(Schema.Boolean),
    timezone: id,
  }),
  Schema.TaggedStruct("copyToRemote", {
    targetUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    authToken: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
    agentIds: Schema.Array(id).check(Schema.isMaxLength(500)),
    includeFiles: Schema.Boolean,
    includeChannels: Schema.Boolean,
    includeChannelMessages: Schema.optional(Schema.Boolean),
    includeHistory: Schema.optional(Schema.Boolean),
    includeWorkflows: Schema.Boolean,
    includeSettings: Schema.Boolean,
    includeServerPreferences: Schema.optional(Schema.Boolean),
    timezone: id,
  }),
]);
export type OpenBotTransferAction = typeof OpenBotTransferAction.Type;

export const OpenBotTransferResult = Schema.Union([
  Schema.TaggedStruct("summary", {
    agents: Schema.Array(OpenBotTransferAgentSummary),
    channelCount: NonNegativeInt,
    workflowCount: NonNegativeInt,
  }),
  Schema.TaggedStruct("exported", {
    token: id,
    fileName: Schema.String,
    size: NonNegativeInt,
    warnings: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("part", {
    bytes: Schema.Uint8ArrayFromBase64,
    offset: NonNegativeInt,
    done: Schema.Boolean,
  }),
  Schema.TaggedStruct("opened", {
    uploadId: id,
  }),
  Schema.TaggedStruct("received", {
    offset: NonNegativeInt,
  }),
  Schema.TaggedStruct("preview", {
    token: id,
    appVersion: Schema.String,
    exportedAt: Schema.NullOr(Schema.String),
    agents: Schema.Array(OpenBotTransferPreviewAgent),
    channels: Schema.Array(OpenBotTransferPreviewChannel),
    workflowCount: NonNegativeInt,
    hasSettings: Schema.Boolean,
    channelMessageCount: Schema.optional(NonNegativeInt),
    historyThreadCount: Schema.optional(NonNegativeInt),
    hasServerPreferences: Schema.optional(Schema.Boolean),
    warnings: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("discarded", {}),
  Schema.TaggedStruct("applied", {
    importedAgents: Schema.Array(Schema.Struct({ id, name: Schema.String })),
    importedChannels: Schema.Array(Schema.Struct({ id, name: Schema.String })),
    importedWorkflows: NonNegativeInt,
    importedChannelMessages: Schema.optional(NonNegativeInt),
    importedHistoryThreads: Schema.optional(NonNegativeInt),
    appliedServerPreferences: Schema.optional(Schema.Boolean),
    skipped: Schema.Array(
      Schema.Struct({ key: Schema.String, name: Schema.String, reason: Schema.String }),
    ),
    warnings: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("copiedToRemote", {
    targetUrl: Schema.String,
    importedAgents: Schema.Array(Schema.Struct({ id, name: Schema.String })),
    importedChannels: Schema.Array(Schema.Struct({ id, name: Schema.String })),
    importedWorkflows: NonNegativeInt,
    importedChannelMessages: Schema.optional(NonNegativeInt),
    importedHistoryThreads: Schema.optional(NonNegativeInt),
    appliedServerPreferences: Schema.optional(Schema.Boolean),
    warnings: Schema.Array(Schema.String),
  }),
]);
export type OpenBotTransferResult = typeof OpenBotTransferResult.Type;
