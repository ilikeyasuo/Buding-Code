import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotAskUiKind = Schema.Literals(["ask_ui", "acknowledge_request"]);
export type OpenBotAskUiKind = typeof OpenBotAskUiKind.Type;

export const OpenBotAskUiFieldKind = Schema.Literals([
  "text",
  "select",
  "password",
  "textarea",
  "date",
  "segmented",
  "choice",
  "quick_replies",
]);
export type OpenBotAskUiFieldKind = typeof OpenBotAskUiFieldKind.Type;

export const OpenBotAskUiChoiceOption = Schema.Struct({
  id: Id,
  label: Schema.String.check(Schema.isMaxLength(512)),
  meta: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  selected: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotAskUiChoiceOption = typeof OpenBotAskUiChoiceOption.Type;

export const OpenBotAskUiConfirmField = Schema.Union([
  Schema.Struct({
    label: Schema.String.check(Schema.isMaxLength(256)),
    value: Schema.String.check(Schema.isMaxLength(2_000)),
  }),
  Schema.Struct({
    label: Schema.String.check(Schema.isMaxLength(256)),
    select: Schema.String.check(Schema.isMaxLength(512)),
    options: Schema.Array(Schema.String.check(Schema.isMaxLength(512))),
  }),
]);
export type OpenBotAskUiConfirmField = typeof OpenBotAskUiConfirmField.Type;

export const OpenBotAskUiField = Schema.Struct({
  id: Id,
  label: Schema.String.check(Schema.isMaxLength(512)),
  kind: OpenBotAskUiFieldKind,
  options: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(512)))),
  choiceOptions: Schema.optionalKey(Schema.Array(OpenBotAskUiChoiceOption)),
  value: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  required: Schema.Boolean,
  secret: Schema.optionalKey(Schema.Boolean),
  multiple: Schema.optionalKey(Schema.Boolean),
  placeholder: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
});
export type OpenBotAskUiField = typeof OpenBotAskUiField.Type;

export const OpenBotAskUiValue = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
export type OpenBotAskUiValue = typeof OpenBotAskUiValue.Type;

export const OpenBotAskUiAutoAnswer = Schema.Struct({
  at: Schema.String,
  actionId: Id,
  allowed: Schema.optionalKey(Schema.Boolean),
  done: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotAskUiAutoAnswer = typeof OpenBotAskUiAutoAnswer.Type;

export const OpenBotAskUiResponder = Schema.Struct({
  id: Id,
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  email: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
export type OpenBotAskUiResponder = typeof OpenBotAskUiResponder.Type;

export const OpenBotAskUiButton = Schema.Struct({
  id: Id,
  label: Schema.String.check(Schema.isMaxLength(256)),
  style: Schema.optionalKey(Schema.Literals(["primary", "secondary", "ghost", "danger"])),
  confirm: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotAskUiButton = typeof OpenBotAskUiButton.Type;

export const OpenBotAskUiRequestStatus = Schema.Literals([
  "pending",
  "answered",
  "skipped",
  "expired",
  "closed",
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
  confirmFields: Schema.optionalKey(Schema.Array(OpenBotAskUiConfirmField)),
  submitLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  actions: Schema.Array(OpenBotAskUiButton),
  preview: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))),
  confirmHold: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 400, maximum: 3_000 })),
  ),
  allowText: Schema.optionalKey(Schema.Boolean),
  autoAnswer: Schema.optionalKey(OpenBotAskUiAutoAnswer),
  outcome: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  respondedBy: Schema.optionalKey(OpenBotAskUiResponder),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  status: OpenBotAskUiRequestStatus,
});
export type OpenBotAskUiRequest = typeof OpenBotAskUiRequest.Type;

export const OpenBotAskUiSettledStatus = Schema.Literals([
  "answered",
  "skipped",
  "expired",
  "closed",
]);
export type OpenBotAskUiSettledStatus = typeof OpenBotAskUiSettledStatus.Type;

export const OpenBotAskUiSettledRequest = Schema.Struct({
  request: OpenBotAskUiRequest,
  status: OpenBotAskUiSettledStatus,
  actionId: Schema.optionalKey(Id),
  actionLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  values: Schema.optionalKey(Schema.Record(Schema.String, OpenBotAskUiValue)),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_000))),
  autoAnswer: Schema.optionalKey(OpenBotAskUiAutoAnswer),
  outcome: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  respondedBy: Schema.optionalKey(OpenBotAskUiResponder),
  settledAt: Schema.String,
});
export type OpenBotAskUiSettledRequest = typeof OpenBotAskUiSettledRequest.Type;

export const OpenBotAskUiSnapshot = Schema.Struct({
  pendingRequests: Schema.Array(OpenBotAskUiRequest),
  settledRequests: Schema.optionalKey(Schema.Array(OpenBotAskUiSettledRequest)),
});
export type OpenBotAskUiSnapshot = typeof OpenBotAskUiSnapshot.Type;

export const OpenBotAskUiAction = Schema.Union([
  Schema.TaggedStruct("respond", {
    requestId: Id,
    actionId: Id,
    values: Schema.optionalKey(Schema.Record(Schema.String, OpenBotAskUiValue)),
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
