import * as Schema from "effect/Schema";

export const AGENT_SKILL_TARGETS = [
  "agents",
  "claude",
  "codex",
  "cursor",
  "opencode",
  "gemini",
] as const;

export const AgentSkillTargetId = Schema.Literals(AGENT_SKILL_TARGETS);
export type AgentSkillTargetId = typeof AgentSkillTargetId.Type;

export const AgentSkillTargetInfo = Schema.Struct({
  id: AgentSkillTargetId,
  label: Schema.String,
  directory: Schema.String,
  detected: Schema.Boolean,
  skillCount: Schema.Int,
});
export type AgentSkillTargetInfo = typeof AgentSkillTargetInfo.Type;

export const InstalledAgentSkill = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  targets: Schema.Array(AgentSkillTargetId),
  primaryPath: Schema.String,
  source: Schema.optionalKey(Schema.String),
  sourceName: Schema.optionalKey(Schema.String),
});
export type InstalledAgentSkill = typeof InstalledAgentSkill.Type;

export const AgentSkillDetail = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  instructions: Schema.String,
  rawContent: Schema.String,
  targets: Schema.Array(AgentSkillTargetId),
  primaryPath: Schema.String,
});
export type AgentSkillDetail = typeof AgentSkillDetail.Type;

export const OnlineAgentSkillItem = Schema.Struct({
  id: Schema.String,
  skillId: Schema.String,
  name: Schema.String,
  source: Schema.String,
  installs: Schema.Int,
});
export type OnlineAgentSkillItem = typeof OnlineAgentSkillItem.Type;

export const OnlineRepoSkillSummary = Schema.Struct({
  skillId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  relativeDir: Schema.String,
  files: Schema.Array(Schema.String),
});
export type OnlineRepoSkillSummary = typeof OnlineRepoSkillSummary.Type;

export class AgentSkillsError extends Schema.TaggedError<AgentSkillsError>()("AgentSkillsError", {
  message: Schema.String,
}) {}

export const AgentSkillsAction = Schema.Union([
  Schema.TaggedStruct("list", {}),
  Schema.TaggedStruct("read", {
    skillId: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("save", {
    skillId: Schema.optionalKey(Schema.NonEmptyString),
    name: Schema.NonEmptyString,
    description: Schema.String,
    instructions: Schema.String,
    targets: Schema.Array(AgentSkillTargetId),
  }),
  Schema.TaggedStruct("remove", {
    skillId: Schema.NonEmptyString,
    targets: Schema.optionalKey(Schema.Array(AgentSkillTargetId)),
  }),
  Schema.TaggedStruct("syncTargets", {
    skillId: Schema.NonEmptyString,
    targets: Schema.Array(AgentSkillTargetId),
  }),
  Schema.TaggedStruct("searchOnline", {
    query: Schema.String,
    limit: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("previewOnline", {
    source: Schema.NonEmptyString,
    skillId: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("installOnline", {
    source: Schema.NonEmptyString,
    skillId: Schema.NonEmptyString,
    targets: Schema.Array(AgentSkillTargetId),
  }),
  Schema.TaggedStruct("inspectSource", {
    source: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("installSource", {
    source: Schema.NonEmptyString,
    skillIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    targets: Schema.Array(AgentSkillTargetId),
  }),
  Schema.TaggedStruct("syncSource", {
    source: Schema.NonEmptyString,
    targets: Schema.Array(AgentSkillTargetId),
  }),
  Schema.TaggedStruct("removeSource", {
    source: Schema.NonEmptyString,
    targets: Schema.optionalKey(Schema.Array(AgentSkillTargetId)),
  }),
]);
export type AgentSkillsAction = typeof AgentSkillsAction.Type;

export const AgentSkillsResult = Schema.Union([
  Schema.TaggedStruct("listed", {
    targets: Schema.Array(AgentSkillTargetInfo),
    skills: Schema.Array(InstalledAgentSkill),
  }),
  Schema.TaggedStruct("detail", {
    skill: AgentSkillDetail,
  }),
  Schema.TaggedStruct("online", {
    query: Schema.String,
    items: Schema.Array(OnlineAgentSkillItem),
  }),
  Schema.TaggedStruct("preview", {
    source: Schema.String,
    skillId: Schema.String,
    name: Schema.String,
    description: Schema.String,
    instructions: Schema.String,
    files: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("sourceInspected", {
    source: Schema.String,
    repoUrl: Schema.String,
    name: Schema.String,
    description: Schema.String,
    version: Schema.optionalKey(Schema.String),
    hasPluginExtras: Schema.Boolean,
    skills: Schema.Array(OnlineRepoSkillSummary),
  }),
]);
export type AgentSkillsResult = typeof AgentSkillsResult.Type;
