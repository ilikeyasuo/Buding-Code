import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotCustomWidgetLayout = Schema.Literals([
  "number",
  "progress",
  "list",
  "text",
  "design",
]);
export type OpenBotCustomWidgetLayout = typeof OpenBotCustomWidgetLayout.Type;

export const OpenBotCustomWidgetAccent = Schema.Literals([
  "blue",
  "green",
  "orange",
  "purple",
  "pink",
  "teal",
  "red",
  "gray",
]);
export type OpenBotCustomWidgetAccent = typeof OpenBotCustomWidgetAccent.Type;

export const OpenBotCustomWidgetRefreshMinutes = Schema.Literals([15, 30, 60, 180, 360, 720, 1440]);
export type OpenBotCustomWidgetRefreshMinutes = typeof OpenBotCustomWidgetRefreshMinutes.Type;

export const OpenBotCustomWidgetRefreshFailure = Schema.Literals([
  "start",
  "exit",
  "timeout",
  "output",
]);
export type OpenBotCustomWidgetRefreshFailure = typeof OpenBotCustomWidgetRefreshFailure.Type;

export const OpenBotCustomWidgetHealthType = Schema.Literals([
  "steps",
  "distance",
  "activeEnergy",
  "water",
  "caffeine",
  "dietaryEnergy",
  "protein",
  "carbohydrates",
  "fat",
]);
export type OpenBotCustomWidgetHealthType = typeof OpenBotCustomWidgetHealthType.Type;

export const OpenBotCustomWidgetHealthKey = Schema.Literals(["total", "amount", "daily", "labels"]);
export type OpenBotCustomWidgetHealthKey = typeof OpenBotCustomWidgetHealthKey.Type;

export const OpenBotCustomWidgetPictureType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
export type OpenBotCustomWidgetPictureType = typeof OpenBotCustomWidgetPictureType.Type;

export const OpenBotCustomWidgetTrend = Schema.Struct({
  points: Schema.Array(Schema.Number),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OpenBotCustomWidgetTrend = typeof OpenBotCustomWidgetTrend.Type;

export const OpenBotCustomWidgetListItem = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
});
export type OpenBotCustomWidgetListItem = typeof OpenBotCustomWidgetListItem.Type;

export const OpenBotCustomWidgetPictureInfo = Schema.Struct({
  key: Schema.NonEmptyString,
  type: OpenBotCustomWidgetPictureType,
  bytes: Schema.Int,
  hash: Schema.String,
});
export type OpenBotCustomWidgetPictureInfo = typeof OpenBotCustomWidgetPictureInfo.Type;

export const OpenBotCustomWidgetPicture = Schema.Struct({
  key: Schema.NonEmptyString,
  type: OpenBotCustomWidgetPictureType,
  hash: Schema.String,
  data: Schema.String,
});
export type OpenBotCustomWidgetPicture = typeof OpenBotCustomWidgetPicture.Type;

export const OpenBotCustomWidgetPictureUpload = Schema.Struct({
  key: Schema.NonEmptyString,
  type: OpenBotCustomWidgetPictureType,
  dataBase64: Schema.String,
});
export type OpenBotCustomWidgetPictureUpload = typeof OpenBotCustomWidgetPictureUpload.Type;

export const OpenBotCustomWidgetDesign = Schema.Struct({
  background: Schema.Unknown,
  families: Schema.Record(Schema.String, Schema.Unknown),
  values: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  pictures: Schema.optionalKey(Schema.Array(OpenBotCustomWidgetPictureInfo)),
});
export type OpenBotCustomWidgetDesign = typeof OpenBotCustomWidgetDesign.Type;

export const OpenBotCustomWidgetBody = Schema.Union([
  Schema.Struct({
    layout: Schema.Literal("number"),
    value: Schema.String,
    caption: Schema.optionalKey(Schema.String),
    trend: Schema.optionalKey(OpenBotCustomWidgetTrend),
  }),
  Schema.Struct({
    layout: Schema.Literal("progress"),
    value: Schema.Number,
    max: Schema.Number,
    caption: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    layout: Schema.Literal("list"),
    items: Schema.Array(OpenBotCustomWidgetListItem),
  }),
  Schema.Struct({
    layout: Schema.Literal("text"),
    text: Schema.String,
  }),
  Schema.Struct({
    layout: Schema.Literal("design"),
    design: OpenBotCustomWidgetDesign,
  }),
]);
export type OpenBotCustomWidgetBody = typeof OpenBotCustomWidgetBody.Type;

export const OpenBotCustomWidgetHealthSource = Schema.Struct({
  type: OpenBotCustomWidgetHealthType,
  days: Schema.Int,
  keys: Schema.Struct({
    total: Schema.optionalKey(Schema.String),
    amount: Schema.optionalKey(Schema.String),
    daily: Schema.optionalKey(Schema.String),
    labels: Schema.optionalKey(Schema.String),
  }),
});
export type OpenBotCustomWidgetHealthSource = typeof OpenBotCustomWidgetHealthSource.Type;

export const OpenBotCustomWidgetRefresh = Schema.Union([
  Schema.Struct({
    source: Schema.Literal("command"),
    on: Schema.Boolean,
    everyMinutes: OpenBotCustomWidgetRefreshMinutes,
    refreshedAt: Schema.optionalKey(Schema.String),
    failure: Schema.optionalKey(OpenBotCustomWidgetRefreshFailure),
    failedAt: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    source: Schema.Literal("health"),
    on: Schema.Boolean,
    health: OpenBotCustomWidgetHealthSource,
  }),
]);
export type OpenBotCustomWidgetRefresh = typeof OpenBotCustomWidgetRefresh.Type;

export const OpenBotCustomWidgetRefreshInput = Schema.Union([
  Schema.Struct({
    source: Schema.Literal("command"),
    command: Schema.NonEmptyString,
    everyMinutes: OpenBotCustomWidgetRefreshMinutes,
    on: Schema.Boolean,
  }),
  Schema.Struct({
    source: Schema.Literal("health"),
    health: OpenBotCustomWidgetHealthSource,
    on: Schema.Boolean,
  }),
]);
export type OpenBotCustomWidgetRefreshInput = typeof OpenBotCustomWidgetRefreshInput.Type;

export const OpenBotCustomWidget = Schema.Struct({
  id: Id,
  agentId: Id,
  threadId: Schema.optionalKey(Id),
  name: Schema.String,
  accent: OpenBotCustomWidgetAccent,
  body: OpenBotCustomWidgetBody,
  refresh: Schema.optionalKey(OpenBotCustomWidgetRefresh),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotCustomWidget = typeof OpenBotCustomWidget.Type;

export const OpenBotCustomWidgetsSnapshot = Schema.Struct({
  revision: Schema.Int,
  widgets: Schema.Array(OpenBotCustomWidget),
});
export type OpenBotCustomWidgetsSnapshot = typeof OpenBotCustomWidgetsSnapshot.Type;

export const OpenBotCustomWidgetRefreshStatus = Schema.Union([
  Schema.TaggedStruct("refreshed", {
    widget: OpenBotCustomWidget,
  }),
  Schema.TaggedStruct("failed", {
    failure: OpenBotCustomWidgetRefreshFailure,
    detail: Schema.String,
  }),
  Schema.TaggedStruct("gone", {}),
  Schema.TaggedStruct("stopped", {}),
  Schema.TaggedStruct("unsupported", {}),
]);
export type OpenBotCustomWidgetRefreshStatus = typeof OpenBotCustomWidgetRefreshStatus.Type;

export const OpenBotCustomWidgetAction = Schema.Union([
  Schema.TaggedStruct("create", {
    agentId: Id,
    threadId: Schema.optionalKey(Id),
    ownerIds: Schema.optionalKey(Schema.Array(Id)),
    name: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
    accent: OpenBotCustomWidgetAccent,
    body: OpenBotCustomWidgetBody,
    pictures: Schema.optionalKey(Schema.Array(OpenBotCustomWidgetPictureUpload)),
    refresh: Schema.optionalKey(OpenBotCustomWidgetRefreshInput),
  }),
  Schema.TaggedStruct("update", {
    widgetId: Id,
    name: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(32))),
    accent: Schema.optionalKey(OpenBotCustomWidgetAccent),
    body: Schema.optionalKey(OpenBotCustomWidgetBody),
    pictures: Schema.optionalKey(Schema.Array(OpenBotCustomWidgetPictureUpload)),
    refresh: Schema.optionalKey(Schema.NullOr(OpenBotCustomWidgetRefreshInput)),
  }),
  Schema.TaggedStruct("rename", {
    widgetId: Id,
    name: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
  }),
  Schema.TaggedStruct("autoRefresh", {
    widgetId: Id,
    on: Schema.Boolean,
    everyMinutes: Schema.optionalKey(OpenBotCustomWidgetRefreshMinutes),
  }),
  Schema.TaggedStruct("remove", {
    widgetId: Id,
  }),
  Schema.TaggedStruct("refresh", {
    widgetId: Id,
  }),
  Schema.TaggedStruct("readPicture", {
    widgetId: Id,
    key: Schema.NonEmptyString.check(Schema.isMaxLength(24)),
  }),
]);
export type OpenBotCustomWidgetAction = typeof OpenBotCustomWidgetAction.Type;

export const OpenBotCustomWidgetResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotCustomWidgetsSnapshot,
  }),
  Schema.TaggedStruct("widget", {
    widget: OpenBotCustomWidget,
    snapshot: OpenBotCustomWidgetsSnapshot,
  }),
  Schema.TaggedStruct("refreshed", {
    result: OpenBotCustomWidgetRefreshStatus,
    snapshot: OpenBotCustomWidgetsSnapshot,
  }),
  Schema.TaggedStruct("picture", {
    picture: Schema.NullOr(OpenBotCustomWidgetPicture),
  }),
]);
export type OpenBotCustomWidgetResult = typeof OpenBotCustomWidgetResult.Type;
