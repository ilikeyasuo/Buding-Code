import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotCrmTone = Schema.Literals([
  "info-light",
  "secondary",
  "outline",
  "warning-light",
  "success-light",
  "primary-light",
]);
export type OpenBotCrmTone = typeof OpenBotCrmTone.Type;

export const OpenBotCrmMethod = Schema.Literals(["stripe", "transfer", "crypto", "paypal", "cash"]);
export type OpenBotCrmMethod = typeof OpenBotCrmMethod.Type;

export const OpenBotCrmEvery = Schema.Literals(["month", "quarter", "year", "once"]);
export type OpenBotCrmEvery = typeof OpenBotCrmEvery.Type;

export const OpenBotCrmSourceKind = Schema.Literals(["stripe"]);
export type OpenBotCrmSourceKind = typeof OpenBotCrmSourceKind.Type;

export const OpenBotCrmSourceState = Schema.Literals(["syncing", "ok", "error"]);
export const OpenBotCrmSourceError = Schema.Literals([
  "invalid-key",
  "permission",
  "rate-limited",
  "network",
  "stripe",
]);

export const OpenBotCrmSource = Schema.Struct({
  id: Id,
  kind: OpenBotCrmSourceKind,
  testMode: Schema.Boolean,
  accountLabel: Schema.String,
  keyHint: Schema.String,
  state: OpenBotCrmSourceState,
  errorCode: Schema.NullOr(OpenBotCrmSourceError),
  syncedAt: Schema.NullOr(Schema.String),
  connectedAt: Schema.String,
  skipped: Schema.Struct({
    currency: Schema.Int,
    interval: Schema.Int,
    limit: Schema.Int,
  }),
});
export type OpenBotCrmSource = typeof OpenBotCrmSource.Type;

export const OpenBotCrmStatus = Schema.Struct({
  id: Id,
  label: Schema.NullOr(Schema.String),
  tone: OpenBotCrmTone,
});

export const OpenBotCrmTag = Schema.Struct({
  id: Id,
  label: Schema.String,
});

export const OpenBotCrmProposal = Schema.Struct({
  id: Id,
  agentId: Schema.String,
  customerId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  reason: Schema.String,
  change: Schema.Unknown,
  createdAt: Schema.String,
});
export type OpenBotCrmProposal = typeof OpenBotCrmProposal.Type;

export const OpenBotCrmOverview = Schema.Struct({
  statuses: Schema.Array(OpenBotCrmStatus),
  tags: Schema.Array(OpenBotCrmTag),
  privateFields: Schema.Array(Schema.String),
  agentIds: Schema.Array(Schema.String),
  proposals: Schema.Array(OpenBotCrmProposal),
  sources: Schema.Array(OpenBotCrmSource),
});
export type OpenBotCrmOverview = typeof OpenBotCrmOverview.Type;

export const OpenBotCrmSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  overview: OpenBotCrmOverview,
});
export type OpenBotCrmSnapshot = typeof OpenBotCrmSnapshot.Type;

export const OpenBotCrmPlan = Schema.Struct({
  id: Id,
  customerId: Id,
  name: Schema.String,
  amountMinor: Schema.Int,
  every: OpenBotCrmEvery,
  startsOn: Schema.String,
  endsOn: Schema.NullOr(Schema.String),
  source: Schema.NullOr(OpenBotCrmSourceKind),
});

export const OpenBotCrmCustomer = Schema.Struct({
  id: Id,
  number: Schema.Int,
  name: Schema.String,
  contactName: Schema.String,
  contactEmail: Schema.String,
  phone: Schema.String,
  billingEmail: Schema.String,
  domain: Schema.String,
  taxId: Schema.String,
  address: Schema.String,
  stripeCustomerId: Schema.String,
  notes: Schema.String,
  statusId: Schema.String,
  ownerAgentId: Schema.NullOr(Schema.String),
  method: Schema.NullOr(OpenBotCrmMethod),
  currency: Schema.String,
  tagIds: Schema.Array(Schema.String),
  plans: Schema.Array(OpenBotCrmPlan),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  revision: Schema.Int,
  paidMinor: Schema.Int,
  openMinor: Schema.Int,
  lateMinor: Schema.Int,
  nextDueOn: Schema.NullOr(Schema.String),
  lastPaidAt: Schema.NullOr(Schema.String),
  source: Schema.NullOr(OpenBotCrmSourceKind),
});
export type OpenBotCrmCustomer = typeof OpenBotCrmCustomer.Type;

export const OpenBotCrmPayment = Schema.Struct({
  id: Id,
  number: Schema.Int,
  customerId: Id,
  planId: Schema.NullOr(Schema.String),
  label: Schema.String,
  amountMinor: Schema.Int,
  currency: Schema.String,
  dueOn: Schema.String,
  paidAt: Schema.NullOr(Schema.String),
  method: Schema.NullOr(OpenBotCrmMethod),
  source: Schema.NullOr(OpenBotCrmSourceKind),
});
export type OpenBotCrmPayment = typeof OpenBotCrmPayment.Type;

export const OpenBotCrmActivity = Schema.Struct({
  id: Id,
  customerId: Id,
  actor: Schema.Struct({
    kind: Schema.Literals(["person", "agent", "source"]),
    id: Schema.NullOr(Schema.String),
    name: Schema.NullOr(Schema.String),
  }),
  kind: Schema.String,
  details: Schema.Record(
    Schema.String,
    Schema.NullOr(Schema.Union([Schema.String, Schema.Finite])),
  ),
  proposedBy: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type OpenBotCrmActivity = typeof OpenBotCrmActivity.Type;

export const OpenBotCrmAction = Schema.Union([
  Schema.TaggedStruct("customers", {
    after: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("payments", {
    state: Schema.Literals(["open", "paid"]),
    customerId: Schema.optionalKey(Id),
    after: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("activity", {
    customerId: Id,
    after: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("setSettings", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("apply", {
    change: Schema.Unknown,
  }),
  Schema.TaggedStruct("sourceConnect", {
    kind: OpenBotCrmSourceKind,
    key: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
  }),
  Schema.TaggedStruct("sourceDisconnect", {
    sourceId: Id,
  }),
  Schema.TaggedStruct("sourceSync", {
    sourceId: Id,
  }),
]);
export type OpenBotCrmAction = typeof OpenBotCrmAction.Type;

export const OpenBotCrmResult = Schema.Union([
  Schema.TaggedStruct("customers", {
    customers: Schema.Array(OpenBotCrmCustomer),
    next: Schema.NullOr(Schema.Int),
  }),
  Schema.TaggedStruct("payments", {
    payments: Schema.Array(OpenBotCrmPayment),
    next: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("activity", {
    activity: Schema.Array(OpenBotCrmActivity),
    next: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("settings", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("applied", {
    ok: Schema.Boolean,
    id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    conflict: Schema.optionalKey(Schema.Literal("revision")),
  }),
]);
export type OpenBotCrmResult = typeof OpenBotCrmResult.Type;
