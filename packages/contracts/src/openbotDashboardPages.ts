import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotDashboardPageIcon = Schema.Literals([
  "megaphone",
  "chart",
  "lifebuoy",
  "search",
  "briefcase",
  "code",
  "globe",
  "mail",
  "calendar",
  "gift",
  "palette",
  "brain",
  "book",
  "sparkles",
  "star",
  "zap",
  "shield",
  "store",
  "workflow",
  "card",
]);
export type OpenBotDashboardPageIcon = typeof OpenBotDashboardPageIcon.Type;

export const OpenBotDashboardPageProtection = Schema.Struct({
  salt: Schema.String,
  key: Schema.String,
});
export type OpenBotDashboardPageProtection = typeof OpenBotDashboardPageProtection.Type;

export const OpenBotDashboardPagePublication = Schema.Struct({
  siteId: Id,
  hostname: Schema.String,
  publicUrl: Schema.String,
  contentHash: Schema.String,
  publishedAt: Schema.String,
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pageUpdatedAt: Schema.optionalKey(Schema.String),
  access: Schema.optionalKey(OpenBotDashboardPageProtection),
});
export type OpenBotDashboardPagePublication = typeof OpenBotDashboardPagePublication.Type;

export const OpenBotDashboardPageSummary = Schema.Struct({
  id: Id,
  agentId: Id,
  title: Schema.String,
  icon: Schema.optionalKey(OpenBotDashboardPageIcon),
  html: Schema.optionalKey(Schema.Literal(true)),
  sources: Schema.optionalKey(Schema.Array(Schema.String)),
  nextRefreshAt: Schema.optionalKey(Schema.String),
  publicUrl: Schema.optionalKey(Schema.String),
  publishedAt: Schema.optionalKey(Schema.String),
  protected: Schema.optionalKey(Schema.Literal(true)),
  publicOutdated: Schema.optionalKey(Schema.Literal(true)),
  updatedAt: Schema.String,
});
export type OpenBotDashboardPageSummary = typeof OpenBotDashboardPageSummary.Type;

export const OpenBotDashboardPage = Schema.Struct({
  id: Id,
  agentId: Id,
  title: Schema.String,
  icon: Schema.optionalKey(OpenBotDashboardPageIcon),
  markdown: Schema.optionalKey(Schema.String),
  html: Schema.optionalKey(Schema.String),
  sources: Schema.optionalKey(Schema.Array(Schema.String)),
  routineId: Schema.optionalKey(Id),
  nextRefreshAt: Schema.optionalKey(Schema.String),
  publicUrl: Schema.optionalKey(Schema.String),
  publishedAt: Schema.optionalKey(Schema.String),
  protected: Schema.optionalKey(Schema.Literal(true)),
  publicOutdated: Schema.optionalKey(Schema.Literal(true)),
  published: Schema.optionalKey(OpenBotDashboardPagePublication),
  createdAt: Schema.optionalKey(Schema.String),
  updatedAt: Schema.String,
});
export type OpenBotDashboardPage = typeof OpenBotDashboardPage.Type;

export const OpenBotDashboardPageList = Schema.Struct({
  revision: Schema.Int,
  pages: Schema.Array(OpenBotDashboardPageSummary),
  mainPageId: Schema.optionalKey(Id),
  canPublish: Schema.optionalKey(Schema.Literal(true)),
});
export type OpenBotDashboardPageList = typeof OpenBotDashboardPageList.Type;

export const OpenBotDashboardPageAction = Schema.Union([
  Schema.TaggedStruct("create", {
    agentId: Id,
    title: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
    pageId: Schema.optionalKey(Id),
    markdown: Schema.optionalKey(Schema.String),
    html: Schema.optionalKey(Schema.String),
    icon: Schema.optionalKey(Schema.NullOr(OpenBotDashboardPageIcon)),
    sources: Schema.optionalKey(Schema.Array(Schema.String)),
    routineId: Schema.optionalKey(Schema.NullOr(Id)),
  }),
  Schema.TaggedStruct("update", {
    pageId: Id,
    agentId: Schema.optionalKey(Id),
    title: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
    markdown: Schema.optionalKey(Schema.String),
    html: Schema.optionalKey(Schema.String),
    icon: Schema.optionalKey(Schema.NullOr(OpenBotDashboardPageIcon)),
    sources: Schema.optionalKey(Schema.Array(Schema.String)),
    routineId: Schema.optionalKey(Schema.NullOr(Id)),
  }),
  Schema.TaggedStruct("delete", {
    pageId: Id,
  }),
  Schema.TaggedStruct("setMain", {
    pageId: Id,
  }),
  Schema.TaggedStruct("setIcon", {
    pageId: Id,
    icon: Schema.NullOr(OpenBotDashboardPageIcon),
  }),
  Schema.TaggedStruct("publish", {
    pageId: Id,
    password: Schema.optionalKey(Schema.NullOr(Schema.String)),
    expectedUpdatedAt: Schema.optionalKey(Schema.String),
    expectedPublishedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("unpublish", {
    pageId: Id,
  }),
  Schema.TaggedStruct("setProtection", {
    pageId: Id,
    password: Schema.NullOr(Schema.String),
    expectedUpdatedAt: Schema.optionalKey(Schema.String),
    expectedPublishedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("read", {
    pageId: Id,
  }),
]);
export type OpenBotDashboardPageAction = typeof OpenBotDashboardPageAction.Type;

export const OpenBotDashboardPageResult = Schema.Union([
  Schema.TaggedStruct("list", {
    list: OpenBotDashboardPageList,
  }),
  Schema.TaggedStruct("page", {
    page: Schema.NullOr(OpenBotDashboardPage),
  }),
  Schema.TaggedStruct("saved", {
    pageId: Id,
    list: OpenBotDashboardPageList,
  }),
]);
export type OpenBotDashboardPageResult = typeof OpenBotDashboardPageResult.Type;
