import * as Schema from "effect/Schema";
import { OpenBotChannelRoutineRun, OpenBotRoutineSchedule } from "./openbotChannels.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const TrimmedNonEmptyString = Schema.Trim.check(Schema.isNonEmpty());

export const OPENBOT_ROUTINE_FLOW_STEP_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
] as const;
export const OpenBotRoutineFlowStepStatus = Schema.Literals(OPENBOT_ROUTINE_FLOW_STEP_STATUSES);
export type OpenBotRoutineFlowStepStatus = typeof OpenBotRoutineFlowStepStatus.Type;

export const OpenBotRoutineFlowLink = Schema.Struct({
  id: Id,
  routineId: Id,
  fromAgentId: Id,
  toAgentId: Id,
  instruction: Schema.String,
  createdAt: Schema.String,
});
export type OpenBotRoutineFlowLink = typeof OpenBotRoutineFlowLink.Type;

export const OpenBotRoutineFlowStep = Schema.Struct({
  id: Id,
  runId: Id,
  agentId: Id,
  deliveryId: Schema.NullOr(Schema.String),
  input: Schema.String,
  output: Schema.NullOr(Schema.String),
  status: OpenBotRoutineFlowStepStatus,
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotRoutineFlowStep = typeof OpenBotRoutineFlowStep.Type;

export const OpenBotRoutineFlowPosition = Schema.Struct({
  nodeKey: Id,
  x: Schema.Finite,
  y: Schema.Finite,
});
export type OpenBotRoutineFlowPosition = typeof OpenBotRoutineFlowPosition.Type;

const RoutineFlowWebhookFilter = Schema.Struct({
  pointer: Schema.String,
  value: Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
});

const RoutineFlowTrigger = Schema.Union([
  Schema.Struct({
    id: Schema.optional(Id),
    kind: Schema.Literal("schedule"),
    schedule: OpenBotRoutineSchedule,
    nextRunAt: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    id: Schema.optional(Id),
    kind: Schema.Literal("webhook"),
    eventType: Schema.NullOr(Schema.String),
    filters: Schema.Array(RoutineFlowWebhookFilter),
    url: Schema.NullOr(Schema.String),
  }),
]);

export const OpenBotRoutineFlowRoutineInfo = Schema.Struct({
  id: Id,
  agentId: Id,
  name: Schema.String,
  instruction: Schema.String,
  active: Schema.Boolean,
  timezone: Schema.String,
  limitPolicy: Schema.optional(Schema.Literals(["wait", "skip"])),
  missedPolicy: Schema.optional(Schema.Literals(["skip", "run-once"])),
  runIn: Schema.optional(Schema.Literals(["chat", "thread"])),
  checkScript: Schema.optional(Schema.NullOr(Schema.String)),
  trigger: RoutineFlowTrigger,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotRoutineFlowRoutineInfo = typeof OpenBotRoutineFlowRoutineInfo.Type;

export const OpenBotRoutineFlowRoutine = Schema.Struct({
  routine: OpenBotRoutineFlowRoutineInfo,
  recentRuns: Schema.Array(OpenBotChannelRoutineRun),
  upcomingRuns: Schema.Array(Schema.String),
  steps: Schema.Array(OpenBotRoutineFlowStep),
});
export type OpenBotRoutineFlowRoutine = typeof OpenBotRoutineFlowRoutine.Type;

export const OpenBotRoutineFlowCanvas = Schema.Struct({
  agentId: Id,
  routines: Schema.Array(OpenBotRoutineFlowRoutine),
  links: Schema.Array(OpenBotRoutineFlowLink),
  positions: Schema.Array(OpenBotRoutineFlowPosition),
  placedAgentIds: Schema.Array(Id),
});
export type OpenBotRoutineFlowCanvas = typeof OpenBotRoutineFlowCanvas.Type;

export const OpenBotRoutineFlowsInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
});
export type OpenBotRoutineFlowsInput = typeof OpenBotRoutineFlowsInput.Type;

export const OpenBotRoutineFlowAction = Schema.Union([
  Schema.TaggedStruct("canvas", {
    botId: Id,
  }),
  Schema.TaggedStruct("savePosition", {
    botId: Id,
    nodeKey: Id,
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  Schema.TaggedStruct("removePosition", {
    botId: Id,
    nodeKey: Id,
  }),
  Schema.TaggedStruct("connect", {
    routineId: Id,
    fromAgentId: Id,
    toAgentId: Id,
    instruction: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
  }),
  Schema.TaggedStruct("disconnect", {
    linkId: Id,
  }),
  Schema.TaggedStruct("updateLink", {
    linkId: Id,
    instruction: Schema.String.check(Schema.isMaxLength(20_000)),
  }),
  Schema.TaggedStruct("stopRun", {
    routineId: Id,
    runId: Id,
  }),
]);
export type OpenBotRoutineFlowAction = typeof OpenBotRoutineFlowAction.Type;

export const OpenBotRoutineFlowResult = Schema.Union([
  Schema.TaggedStruct("canvas", {
    canvas: OpenBotRoutineFlowCanvas,
  }),
  Schema.TaggedStruct("link", {
    link: OpenBotRoutineFlowLink,
  }),
  Schema.TaggedStruct("done", {}),
]);
export type OpenBotRoutineFlowResult = typeof OpenBotRoutineFlowResult.Type;
