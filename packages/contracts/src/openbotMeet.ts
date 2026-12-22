import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

const OPENBOT_MEET_CALL_STATUSES = [
  "joining",
  "waiting-admit",
  "joined",
  "ended",
  "declined",
  "failed",
] as const;
export const OpenBotMeetCallStatus = Schema.Literals(OPENBOT_MEET_CALL_STATUSES);
export type OpenBotMeetCallStatus = typeof OpenBotMeetCallStatus.Type;

export const OpenBotMeetTranscriptEntry = Schema.Struct({
  id: Id,
  speaker: Schema.String.check(Schema.isMaxLength(160)),
  text: Schema.String.check(Schema.isMaxLength(8_000)),
  at: Schema.String,
  isAgent: Schema.Boolean,
});
export type OpenBotMeetTranscriptEntry = typeof OpenBotMeetTranscriptEntry.Type;

export const OpenBotMeetCall = Schema.Struct({
  id: Id,
  agentId: Id,
  threadId: Schema.NullOr(Id),
  code: Schema.String.check(Schema.isMaxLength(64)),
  url: Schema.String.check(Schema.isMaxLength(256)),
  guestName: Schema.String.check(Schema.isMaxLength(128)),
  status: OpenBotMeetCallStatus,
  modelId: Schema.String.check(Schema.isMaxLength(128)),
  transcript: Schema.Array(OpenBotMeetTranscriptEntry),
  joinedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type OpenBotMeetCall = typeof OpenBotMeetCall.Type;

export const OpenBotMeetModelSettings = Schema.Struct({
  modelId: Schema.String.check(Schema.isMaxLength(128)),
  defaultModelId: Schema.String.check(Schema.isMaxLength(128)),
  available: Schema.Array(Schema.String.check(Schema.isMaxLength(128))),
  serverModelName: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
});
export type OpenBotMeetModelSettings = typeof OpenBotMeetModelSettings.Type;

export const OpenBotMeetSnapshot = Schema.Struct({
  calls: Schema.Array(OpenBotMeetCall),
  modelSettings: OpenBotMeetModelSettings,
});
export type OpenBotMeetSnapshot = typeof OpenBotMeetSnapshot.Type;

export const OpenBotMeetAction = Schema.Union([
  Schema.TaggedStruct("getModelSettings", {
    callId: Schema.NullOr(Id),
  }),
  Schema.TaggedStruct("setModelSettings", {
    callId: Schema.NullOr(Id),
    modelId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.TaggedStruct("listCalls", {
    agentId: Schema.optionalKey(Id),
    includeEnded: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("getCall", {
    callId: Id,
  }),
  Schema.TaggedStruct("join", {
    agentId: Id,
    codeOrUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
    threadId: Schema.optionalKey(Schema.NullOr(Id)),
    guestName: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    modelId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  Schema.TaggedStruct("leave", {
    callId: Id,
    reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("appendTranscript", {
    callId: Id,
    speaker: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
    isAgent: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("updateStatus", {
    callId: Id,
    status: OpenBotMeetCallStatus,
    error: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(512)))),
  }),
]);
export type OpenBotMeetAction = typeof OpenBotMeetAction.Type;

export const OpenBotMeetResult = Schema.Union([
  Schema.TaggedStruct("modelSettings", {
    settings: OpenBotMeetModelSettings,
  }),
  Schema.TaggedStruct("calls", {
    calls: Schema.Array(OpenBotMeetCall),
    modelSettings: OpenBotMeetModelSettings,
  }),
  Schema.TaggedStruct("call", {
    call: OpenBotMeetCall,
  }),
]);
export type OpenBotMeetResult = typeof OpenBotMeetResult.Type;
