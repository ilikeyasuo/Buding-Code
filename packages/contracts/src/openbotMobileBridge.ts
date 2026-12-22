import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const OpenBotMobileBridgeRequestKind = Schema.Literals([
  "location",
  "health_read",
  "health_write",
]);
export type OpenBotMobileBridgeRequestKind = typeof OpenBotMobileBridgeRequestKind.Type;

export const OpenBotHealthMetricType = Schema.Literals([
  "steps",
  "distance",
  "activeEnergy",
  "dietaryEnergy",
  "heartRate",
  "restingHeartRate",
  "heartRateVariability",
  "sleep",
  "mindfulMinutes",
  "weight",
  "bodyFat",
  "water",
  "caffeine",
  "protein",
  "carbohydrates",
  "fat",
  "workouts",
]);
export type OpenBotHealthMetricType = typeof OpenBotHealthMetricType.Type;

export const OpenBotHealthGroupBy = Schema.Literals(["day", "week", "total"]);
export type OpenBotHealthGroupBy = typeof OpenBotHealthGroupBy.Type;

export const OpenBotHealthReadSpec = Schema.Struct({
  types: Schema.Array(OpenBotHealthMetricType),
  startDate: Schema.String,
  endDate: Schema.String,
  groupBy: Schema.optionalKey(OpenBotHealthGroupBy),
});
export type OpenBotHealthReadSpec = typeof OpenBotHealthReadSpec.Type;

export const OpenBotHealthWriteSample = Schema.Struct({
  type: OpenBotHealthMetricType,
  value: Schema.Number,
  unit: Schema.optionalKey(Schema.String),
  startDate: Schema.String,
  endDate: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
});
export type OpenBotHealthWriteSample = typeof OpenBotHealthWriteSample.Type;

export const OpenBotHealthWriteSpec = Schema.Struct({
  samples: Schema.Array(OpenBotHealthWriteSample),
});
export type OpenBotHealthWriteSpec = typeof OpenBotHealthWriteSpec.Type;

export const OpenBotMobileLocationPayload = Schema.Struct({
  latitude: Schema.optionalKey(Schema.Number),
  longitude: Schema.optionalKey(Schema.Number),
  accuracyMeters: Schema.optionalKey(Schema.Number),
  capturedAt: Schema.optionalKey(Schema.String),
  place: Schema.optionalKey(Schema.String),
});
export type OpenBotMobileLocationPayload = typeof OpenBotMobileLocationPayload.Type;

export const OpenBotMobileBridgeRequest = Schema.Struct({
  requestId: Schema.String,
  kind: OpenBotMobileBridgeRequestKind,
  agentId: Schema.String,
  agentName: Schema.String,
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reason: Schema.String,
  healthRead: Schema.optionalKey(OpenBotHealthReadSpec),
  healthWrite: Schema.optionalKey(OpenBotHealthWriteSpec),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  status: Schema.Literal("pending"),
});
export type OpenBotMobileBridgeRequest = typeof OpenBotMobileBridgeRequest.Type;

export const OpenBotMobileBridgeSnapshot = Schema.Struct({
  pendingRequests: Schema.Array(OpenBotMobileBridgeRequest),
});
export type OpenBotMobileBridgeSnapshot = typeof OpenBotMobileBridgeSnapshot.Type;

export const OpenBotMobileBridgeAction = Schema.Union([
  Schema.TaggedStruct("respond", {
    requestId: TrimmedNonEmptyString,
    status: Schema.Literals(["shared", "saved", "declined"]),
    location: Schema.optionalKey(OpenBotMobileLocationPayload),
    healthData: Schema.optionalKey(Schema.Unknown),
    noData: Schema.optionalKey(Schema.Array(Schema.String)),
    savedCount: Schema.optionalKey(Schema.Int),
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("decline", {
    requestId: TrimmedNonEmptyString,
    reason: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("createInstallCommand", {
    label: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    hostName: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    expiresInMinutes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 30 })),
    ),
    installBaseUrl: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
  }),
]);
export type OpenBotMobileBridgeAction = typeof OpenBotMobileBridgeAction.Type;

export const OpenBotMobileBridgeResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotMobileBridgeSnapshot,
  }),
  Schema.TaggedStruct("installCommand", {
    id: Schema.String,
    command: Schema.String,
    installBaseUrl: Schema.String,
    loopbackOnly: Schema.Boolean,
    warning: Schema.optionalKey(Schema.String),
    expiresAt: Schema.String,
    ttlMinutes: Schema.Int,
    oneTime: Schema.Literal(true),
    safetyNotice: Schema.String,
  }),
]);
export type OpenBotMobileBridgeResult = typeof OpenBotMobileBridgeResult.Type;
