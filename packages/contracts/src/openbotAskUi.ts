import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotAskUiKind = Schema.Literals(["ask_ui", "acknowledge_request"]);
export type OpenBotAskUiKind = typeof OpenBotAskUiKind.Type;

export const OpenBotAskUiField = Schema.Struct({
  id: Id,
  label: Schema.String.check(Schema.isMaxLength(512)),
  kind: Schema.Literals(["select", "text"]),
  options: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(512)))),
  required: Schema.Boolean,
});
export type OpenBotAskUiField = typeof OpenBotAskUiField.Type;

export const OpenBotAskUiButton = Schema.Struct({
  id: Id,
  label: Schema.String.check(Schema.isMaxLength(256)),
  style: Schema.optionalKey(Schema.Literals(["primary", "secondary", "danger"])),
});
export type OpenBotAskUiButton = typeof OpenBotAskUiButton.Type;

export const OpenBotAskUiRequestStatus = Schema.Literals([
  "pending",
  "answered",
  "skipped",
  "expired",
]);
export type OpenBotAskUiRequestStatus = typeof OpenBotAskUiRequestStatus.Type;

export const OpenBotAskUiRequest = Schema.Struct({
  requestId: Id,
  kind: OpenBotAskUiKind,
  agentId: Id,
  agentName: Schema.String.check(Schema.isMaxLength(256)),
  threadId: Schema.optionalKey(Schema.NullOr(Id)),
  title: Schema.String.check(Schema.isMaxLength(512)),
  message: Schema.String.check(Schema.isMaxLength(16_000)),
  danger: Schema.Boolean,
  steps: Schema.Array(Schema.String.check(Schema.isMaxLength(2_000))),
  estimatedMinutes: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  fields: Schema.Array(OpenBotAskUiField),
  actions: Schema.Array(OpenBotAskUiButton),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  status: OpenBotAskUiRequestStatus,
});
export type OpenBotAskUiRequest = typeof OpenBotAskUiRequest.Type;

export const OpenBotAskUiSnapshot = Schema.Struct({
  pendingRequests: Schema.Array(OpenBotAskUiRequest),
});
export type OpenBotAskUiSnapshot = typeof OpenBotAskUiSnapshot.Type;

export const OpenBotAskUiAction = Schema.Union([
  Schema.TaggedStruct("respond", {
    requestId: Id,
    actionId: Id,
    values: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
  }),
  Schema.TaggedStruct("skip", {
    requestId: Id,
  }),
]);
export type OpenBotAskUiAction = typeof OpenBotAskUiAction.Type;

export const OpenBotAskUiResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotAskUiSnapshot,
  }),
]);
export type OpenBotAskUiResult = typeof OpenBotAskUiResult.Type;
