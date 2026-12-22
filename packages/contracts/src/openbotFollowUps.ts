import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OPENBOT_FOLLOW_UP_TOPICS = ["commitment", "waiting", "goal", "idea"] as const;
export const OpenBotFollowUpTopic = Schema.Literals(OPENBOT_FOLLOW_UP_TOPICS);
export type OpenBotFollowUpTopic = typeof OpenBotFollowUpTopic.Type;

export const OPENBOT_FOLLOW_UP_SOURCES = ["chat", "email", "github"] as const;
export const OpenBotFollowUpSource = Schema.Literals(OPENBOT_FOLLOW_UP_SOURCES);
export type OpenBotFollowUpSource = typeof OpenBotFollowUpSource.Type;

export const OPENBOT_FOLLOW_UP_STATES = ["open", "done", "dismissed"] as const;
export const OpenBotFollowUpState = Schema.Literals(OPENBOT_FOLLOW_UP_STATES);
export type OpenBotFollowUpState = typeof OpenBotFollowUpState.Type;

const OPENBOT_FOLLOW_UP_ISSUES = ["provider", "budget", "mail", "github", "capacity"] as const;
export const OpenBotFollowUpIssue = Schema.Literals(OPENBOT_FOLLOW_UP_ISSUES);
export type OpenBotFollowUpIssue = typeof OpenBotFollowUpIssue.Type;

const OPENBOT_FOLLOW_UP_ITEM_ACTIONS = [
  "done",
  "dismiss",
  "reopen",
  "pin",
  "unpin",
  "unsnooze",
  "accept",
] as const;
export const OpenBotFollowUpItemAction = Schema.Literals(OPENBOT_FOLLOW_UP_ITEM_ACTIONS);
export type OpenBotFollowUpItemAction = typeof OpenBotFollowUpItemAction.Type;

export const OPENBOT_ASSISTANCE_FREQUENCIES = ["quiet", "normal", "active"] as const;
export const OpenBotAssistanceFrequency = Schema.Literals(OPENBOT_ASSISTANCE_FREQUENCIES);
export type OpenBotAssistanceFrequency = typeof OpenBotAssistanceFrequency.Type;

export const OPENBOT_ASSISTANCE_OFFER_KINDS = ["conflict", "unblocked", "nextStep"] as const;
export const OpenBotAssistanceOfferKind = Schema.Literals(OPENBOT_ASSISTANCE_OFFER_KINDS);
export type OpenBotAssistanceOfferKind = typeof OpenBotAssistanceOfferKind.Type;

const OPENBOT_ASSISTANCE_ISSUES = [
  "paused",
  "access",
  "provider",
  "capacity",
  "pricing",
  "limit",
  "usage",
  "mail",
  "reserve",
  "model",
] as const;
export const OpenBotAssistanceIssue = Schema.Literals(OPENBOT_ASSISTANCE_ISSUES);
export type OpenBotAssistanceIssue = typeof OpenBotAssistanceIssue.Type;

const OPENBOT_ASSISTANCE_OFFER_ACTIONS = ["accept", "later", "resume", "dismiss", "stop"] as const;
export const OpenBotAssistanceOfferAction = Schema.Literals(OPENBOT_ASSISTANCE_OFFER_ACTIONS);
export type OpenBotAssistanceOfferAction = typeof OpenBotAssistanceOfferAction.Type;

export const OpenBotFollowUpPreferences = Schema.Struct({
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  enabled: Schema.Boolean,
  topics: Schema.Array(OpenBotFollowUpTopic),
  timezone: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  startHour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  endHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })),
  alerts: Schema.Boolean,
});
export type OpenBotFollowUpPreferences = typeof OpenBotFollowUpPreferences.Type;

export const OpenBotFollowUpSettings = Schema.Struct({
  enabled: Schema.Boolean,
  agentIds: Schema.NullOr(Schema.Array(Id)),
  topics: Schema.Array(OpenBotFollowUpTopic),
  focus: Schema.String.check(Schema.isMaxLength(400)),
  timezone: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  startHour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  endHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })),
  alerts: Schema.Boolean,
  mailboxId: Schema.NullOr(Id),
  mailAgentId: Schema.NullOr(Id),
  github: Schema.Boolean,
});
export type OpenBotFollowUpSettings = typeof OpenBotFollowUpSettings.Type;

export const OpenBotFollowUpPrevious = Schema.Struct({
  messageId: Id,
  evidence: Schema.String.check(Schema.isMaxLength(240)),
  sourceAt: Schema.String,
});
export type OpenBotFollowUpPrevious = typeof OpenBotFollowUpPrevious.Type;

export const OpenBotFollowUpItem = Schema.Struct({
  id: Id,
  agentId: Id,
  topic: OpenBotFollowUpTopic,
  source: OpenBotFollowUpSource,
  messageId: Schema.NullOr(Id),
  title: Schema.String.check(Schema.isMaxLength(140)),
  reason: Schema.String.check(Schema.isMaxLength(360)),
  evidence: Schema.String.check(Schema.isMaxLength(240)),
  draft: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1200))),
  dueAt: Schema.NullOr(Schema.String),
  snoozedUntil: Schema.NullOr(Schema.String),
  resumedAt: Schema.optionalKey(Schema.String),
  state: OpenBotFollowUpState,
  pinned: Schema.Boolean,
  updatedAt: Schema.String,
  sourceAt: Schema.String,
  previous: Schema.optionalKey(OpenBotFollowUpPrevious),
});
export type OpenBotFollowUpItem = typeof OpenBotFollowUpItem.Type;

export const OpenBotFollowUpMailbox = Schema.Struct({
  id: Id,
  address: Schema.String.check(Schema.isMaxLength(320)),
});
export type OpenBotFollowUpMailbox = typeof OpenBotFollowUpMailbox.Type;

export const OpenBotFollowUpWatch = Schema.Struct({
  repo: Schema.String.check(Schema.isMaxLength(140)),
  number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999_999 })),
  nextCheck: Schema.String,
});
export type OpenBotFollowUpWatch = typeof OpenBotFollowUpWatch.Type;

export const OpenBotFollowUpPullLink = Schema.Struct({
  repo: Schema.String.check(Schema.isMaxLength(140)),
  number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999_999 })),
});
export type OpenBotFollowUpPullLink = typeof OpenBotFollowUpPullLink.Type;

export const OpenBotAssistanceSettings = Schema.Struct({
  agentId: Schema.NullOr(Id),
  selection: Schema.NullOr(Id),
  frequency: OpenBotAssistanceFrequency,
  contact: Schema.Boolean,
  allowUnpriced: Schema.Boolean,
  dailyLimitCents: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 })),
  ),
  reservePercent: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
});
export type OpenBotAssistanceSettings = typeof OpenBotAssistanceSettings.Type;

export const OpenBotAssistanceOfferSource = Schema.Struct({
  messageId: Schema.NullOr(Id),
  evidence: Schema.String.check(Schema.isMaxLength(240)),
  at: Schema.String,
});
export type OpenBotAssistanceOfferSource = typeof OpenBotAssistanceOfferSource.Type;

export const OpenBotAssistanceOffer = Schema.Struct({
  id: Id,
  kind: OpenBotAssistanceOfferKind,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  message: Schema.String.check(Schema.isMaxLength(480)),
  draft: Schema.String.check(Schema.isMaxLength(1200)),
  expiresAt: Schema.String,
  laterUntil: Schema.NullOr(Schema.String),
  sources: Schema.Array(OpenBotAssistanceOfferSource),
});
export type OpenBotAssistanceOffer = typeof OpenBotAssistanceOffer.Type;

export const OpenBotAssistanceChoice = Schema.Struct({
  agentId: Id,
  selection: Id,
  provider: Schema.String.check(Schema.isMaxLength(128)),
  model: Schema.String.check(Schema.isMaxLength(256)),
  priced: Schema.Boolean,
  remainingPercent: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
});
export type OpenBotAssistanceChoice = typeof OpenBotAssistanceChoice.Type;

export function reserveBlocksReview(
  remainingPercent: number | null,
  reservePercent: number,
): boolean {
  return remainingPercent === null ? reservePercent > 0 : remainingPercent <= reservePercent;
}

export const OpenBotAssistanceUsage = Schema.Struct({
  reviews: Schema.Int,
  investigations: Schema.Int,
  tokens: Schema.Int,
  unknown: Schema.Int,
  costMicros: Schema.Int,
  reservedMicros: Schema.Int,
  resetAt: Schema.String,
});
export type OpenBotAssistanceUsage = typeof OpenBotAssistanceUsage.Type;

export const OpenBotAssistanceAccountUsage = Schema.Struct({
  revision: Schema.Int,
  dailyLimitCents: Schema.NullOr(Schema.Int),
  costMicros: Schema.Int,
  reservedMicros: Schema.Int,
  unknown: Schema.Int,
});
export type OpenBotAssistanceAccountUsage = typeof OpenBotAssistanceAccountUsage.Type;

export const OpenBotAssistanceRoutine = Schema.Struct({
  id: Id,
  name: Schema.String.check(Schema.isMaxLength(200)),
  expression: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  nextRunAt: Schema.String,
  timezone: Schema.String.check(Schema.isMaxLength(120)),
});
export type OpenBotAssistanceRoutine = typeof OpenBotAssistanceRoutine.Type;

export const OpenBotAssistanceSnapshot = Schema.Struct({
  revision: Schema.Int,
  settings: OpenBotAssistanceSettings,
  choices: Schema.Array(OpenBotAssistanceChoice),
  routines: Schema.Array(OpenBotAssistanceRoutine),
  offers: Schema.Array(OpenBotAssistanceOffer),
  stopped: Schema.Array(OpenBotAssistanceOfferKind),
  ratings: Schema.Array(
    Schema.Struct({
      kind: OpenBotAssistanceOfferKind,
      accepted: Schema.Boolean,
    }),
  ),
  quiet: Schema.Array(
    Schema.Struct({
      kind: OpenBotAssistanceOfferKind,
      until: Schema.String,
    }),
  ),
  lastCheckedAt: Schema.NullOr(Schema.String),
  nextCheckAt: Schema.NullOr(Schema.String),
  pending: Schema.Int,
  issue: Schema.NullOr(OpenBotAssistanceIssue),
  usage: OpenBotAssistanceUsage,
  account: Schema.NullOr(OpenBotAssistanceAccountUsage),
});
export type OpenBotAssistanceSnapshot = typeof OpenBotAssistanceSnapshot.Type;

export const OpenBotFollowUpsSnapshot = Schema.Struct({
  preferences: Schema.NullOr(OpenBotFollowUpPreferences),
  included: Schema.Boolean,
  agents: Schema.Array(Schema.Struct({ id: Id, name: Schema.String })),
  settings: OpenBotFollowUpSettings,
  revision: Schema.Int,
  items: Schema.Array(OpenBotFollowUpItem),
  today: Schema.Array(Id),
  reviewing: Schema.Boolean,
  pending: Schema.Int,
  watches: Schema.Array(OpenBotFollowUpWatch),
  unwatched: Schema.Array(OpenBotFollowUpPullLink),
  lastCheckedAt: Schema.NullOr(Schema.String),
  nextCheckAt: Schema.NullOr(Schema.String),
  reviewsToday: Schema.Int,
  issue: Schema.NullOr(OpenBotFollowUpIssue),
  mailboxes: Schema.Array(OpenBotFollowUpMailbox),
  githubAvailable: Schema.Boolean,
  assistance: OpenBotAssistanceSnapshot,
});
export type OpenBotFollowUpsSnapshot = typeof OpenBotFollowUpsSnapshot.Type;

export const OpenBotFollowUpsAction = Schema.Union([
  Schema.TaggedStruct("updateSettings", {
    settings: OpenBotFollowUpSettings,
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    recent: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("updatePreferences", {
    preferences: Schema.NullOr(OpenBotFollowUpPreferences),
  }),
  Schema.TaggedStruct("setIncluded", {
    included: Schema.Boolean,
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.TaggedStruct("createItem", {
    agentId: Id,
    topic: OpenBotFollowUpTopic,
    source: Schema.optionalKey(OpenBotFollowUpSource),
    messageId: Schema.optionalKey(Schema.NullOr(Id)),
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(140)),
    reason: Schema.String.check(Schema.isMaxLength(360)),
    evidence: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
    draft: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1200)))),
    dueAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    pinned: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("itemAction", {
    id: Id,
    action: OpenBotFollowUpItemAction,
  }),
  Schema.TaggedStruct("snoozeItem", {
    id: Id,
    until: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  }),
  Schema.TaggedStruct("editItem", {
    id: Id,
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(140)),
    dueAt: Schema.NullOr(Schema.String),
    updatedAt: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("undoItem", {
    id: Id,
    updatedAt: Schema.String,
  }),
  Schema.TaggedStruct("deleteItem", {
    id: Id,
  }),
  Schema.TaggedStruct("reviewNow", {}),
  Schema.TaggedStruct("watchPull", {
    repo: TrimmedNonEmptyString.check(Schema.isMaxLength(140)),
    number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999_999 })),
    agentId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("unwatchPull", {
    repo: TrimmedNonEmptyString.check(Schema.isMaxLength(140)),
    number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999_999 })),
  }),
  Schema.TaggedStruct("forgetAll", {
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.TaggedStruct("updateAssistanceSettings", {
    settings: OpenBotAssistanceSettings,
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.TaggedStruct("updateAssistanceAccountLimit", {
    dailyLimitCents: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 })),
    ),
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    accountRevision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.TaggedStruct("account", {
    dailyLimitCents: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 })),
    ),
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    accountRevision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  Schema.TaggedStruct("assistanceOfferAction", {
    id: Id,
    version: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    action: OpenBotAssistanceOfferAction,
  }),
  Schema.TaggedStruct("createAssistanceOffer", {
    kind: OpenBotAssistanceOfferKind,
    topic: Schema.optionalKey(OpenBotFollowUpTopic),
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(480)),
    draft: TrimmedNonEmptyString.check(Schema.isMaxLength(1200)),
    evidence: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
    messageId: Schema.optionalKey(Schema.NullOr(Id)),
    expiresInHours: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 720 })),
    ),
  }),
  Schema.TaggedStruct("resetAssistance", {
    revision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
]);
export type OpenBotFollowUpsAction = typeof OpenBotFollowUpsAction.Type;

export const OpenBotFollowUpsResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotFollowUpsSnapshot,
  }),
  Schema.TaggedStruct("item", {
    item: OpenBotFollowUpItem,
    snapshot: OpenBotFollowUpsSnapshot,
  }),
]);
export type OpenBotFollowUpsResult = typeof OpenBotFollowUpsResult.Type;
