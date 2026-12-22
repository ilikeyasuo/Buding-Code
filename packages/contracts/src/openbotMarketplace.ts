import { ModelSelection } from "./modelSelection.ts";
import { OpenBotSkillRef } from "./openbot.ts";
import { OpenBotRoutineSchedule } from "./openbotChannels.ts";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const id = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export const OPENBOT_MARKET_CATEGORIES = [
  "productivity",
  "documents",
  "design",
  "research",
  "data-analytics",
  "automation",
  "coding",
  "other",
] as const;
const category = Schema.Literals(OPENBOT_MARKET_CATEGORIES);
const install = { timezone: id, modelSelection: Schema.optional(ModelSelection) };
const publication = { botId: id, expectedPreview: id };
const review = { category, showCreatorAvatar: Schema.Boolean };
const search = {
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  cursor: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),

  featured: Schema.optionalKey(Schema.Boolean),
  verified: Schema.optional(Schema.Boolean),
  category: Schema.optionalKey(category),
};
export const OpenBotMarketplaceInput = Schema.Union([
  Schema.TaggedStruct("account", {}),
  Schema.TaggedStruct("start", { email: TrimmedNonEmptyString.check(Schema.isMaxLength(320)) }),
  Schema.TaggedStruct("verify", {
    challengeId: id,
    code: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  }),
  Schema.TaggedStruct("logout", {}),
  Schema.TaggedStruct("skills", {
    ...search,
    sort: Schema.optional(Schema.Literals(["installs", "updated", "name"])),
  }),
  Schema.TaggedStruct("skill", { skillId: id }),
  Schema.TaggedStruct("installSkill", {
    botId: id,
    skillId: id,
    versionId: id,
    replaceModified: Schema.optional(Schema.Boolean),
  }),
  Schema.TaggedStruct("agents", { ...search, sort: Schema.optional(Schema.Literal("installs")) }),
  Schema.TaggedStruct("agent", { listingId: id }),
  Schema.TaggedStruct("listingLink", {
    /** The link must match the installation destination selected by the user. */
    kind: Schema.Literals(["skill", "agent"]),
    link: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  }),
  Schema.TaggedStruct("installAgent", {
    listingId: id,
    versionId: id,
    ...install,
    botId: Schema.optional(id),
    replaceSkillIds: Schema.optional(Schema.Array(id)),
  }),
  Schema.TaggedStruct("template", { link: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)) }),
  Schema.TaggedStruct("installTemplate", { templateId: id, expectedUpdatedAt: id, ...install }),
  Schema.TaggedStruct("prepareTemplate", { botId: id }),
  Schema.TaggedStruct("publishTemplate", publication),
  Schema.TaggedStruct("unpublishTemplate", { botId: id }),
  Schema.TaggedStruct("prepareAgent", { botId: id }),
  Schema.TaggedStruct("submitAgent", { ...publication, ...review, listingId: Schema.optional(id) }),
  Schema.TaggedStruct("localSkills", {}),
  Schema.TaggedStruct("prepareSkill", OpenBotSkillRef.fields),
  Schema.TaggedStruct("submitSkill", { draftId: id, ...review, skillId: Schema.optional(id) }),
  Schema.TaggedStruct("mine", {}),
]);
export type OpenBotMarketplaceInput = typeof OpenBotMarketplaceInput.Type;

const summary = Schema.Struct({
  id,
  name: Schema.String,
  description: Schema.String,
  creatorName: Schema.String,
  version: Schema.Number,
  installs: Schema.Number,
  verified: Schema.optional(Schema.Boolean),
  featured: Schema.Boolean,
});
const profile = {
  name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  skills: Schema.Array(
    Schema.Struct({
      skillId: Schema.optional(id),
      name: Schema.String,
      markdown: Schema.optional(Schema.String),
    }),
  ),
  routines: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      instruction: Schema.String,
      active: Schema.Boolean,
      schedule: OpenBotRoutineSchedule,
    }),
  ),
};
const agent = { ...profile, id, creatorName: Schema.String };
const submission = Schema.Struct({
  name: Schema.String,
  version: Schema.Number,
  status: Schema.Literals(["pending", "approved", "rejected"]),
  rejectionNote: Schema.NullOr(Schema.String),
});
export const OpenBotMarketplaceResult = Schema.Union([
  /** Credentials stay on the host. Only the login identity is shared with administrators. */
  Schema.TaggedStruct("account", { email: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("challenge", {
    challengeId: id,
    email: Schema.String,
    expiresAt: Schema.Number,
    resendAt: Schema.Number,
  }),
  Schema.TaggedStruct("skills", {
    items: Schema.Array(summary),
    nextCursor: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("agents", {
    items: Schema.Array(summary),
    nextCursor: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("skill", {
    ...summary.fields,
    shareUrl: Schema.String,
    versionId: id,
    instructions: Schema.String,
    files: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("agent", {
    ...agent,
    shareUrl: Schema.String,
    versionId: id,
    installedBotId: Schema.NullOr(id),
    installedVersionId: Schema.NullOr(id),
  }),
  Schema.TaggedStruct("template", { ...agent, updatedAt: id }),
  Schema.TaggedStruct("installed", {
    botId: id,
    updated: Schema.optional(Schema.Boolean),
    replacedSkillCount: Schema.optional(Schema.Int),
  }),
  Schema.TaggedStruct("preparedTemplate", {
    ...profile,
    preview: id,
    shareUrl: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("published", { shareUrl: Schema.String }),
  Schema.TaggedStruct("unpublished", {}),
  Schema.TaggedStruct("preparedAgent", { ...profile, preview: id }),
  Schema.TaggedStruct("localSkills", {
    items: Schema.Array(Schema.Struct({ id, name: Schema.String, version: Schema.Number })),
  }),
  Schema.TaggedStruct("preparedSkill", {
    draftId: id,
    name: Schema.String,
    description: Schema.String,
    files: Schema.Array(Schema.String),
    instructions: Schema.String,
  }),
  Schema.TaggedStruct("submitted", submission.fields),
  Schema.TaggedStruct("mine", {
    agents: Schema.Array(Schema.Struct({ ...submission.fields, listingId: id })),
    skills: Schema.Array(Schema.Struct({ ...submission.fields, skillId: id })),
  }),
]);
export type OpenBotMarketplaceResult = typeof OpenBotMarketplaceResult.Type;
