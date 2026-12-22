import * as Schema from "effect/Schema";
import { OpenBotMessagingPlatform } from "./openbotIntegrations.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const DisplayName = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OPENBOT_ROUTINE_RESULT_DELIVERY_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
  "uncertain",
] as const;
export const OpenBotRoutineResultDeliveryStatus = Schema.Literals(
  OPENBOT_ROUTINE_RESULT_DELIVERY_STATUSES,
);
export type OpenBotRoutineResultDeliveryStatus = typeof OpenBotRoutineResultDeliveryStatus.Type;

export const OPENBOT_ROUTINE_RESULT_DELIVERY_REASONS = [
  "expired",
  "connection-gone",
  "refused",
  "send-failed",
  "restart",
  "stopped",
] as const;
export const OpenBotRoutineResultDeliveryReason = Schema.Literals(
  OPENBOT_ROUTINE_RESULT_DELIVERY_REASONS,
);
export type OpenBotRoutineResultDeliveryReason = typeof OpenBotRoutineResultDeliveryReason.Type;

export const OpenBotRoutineResultPlace = Schema.Struct({
  id: Id,
  name: Schema.String.check(Schema.isMaxLength(256)),
});
export type OpenBotRoutineResultPlace = typeof OpenBotRoutineResultPlace.Type;

export const OpenBotRoutineResultConnectionOption = Schema.Struct({
  connectionId: Id,
  platform: OpenBotMessagingPlatform,
  connectionName: Schema.String.check(Schema.isMaxLength(256)),
  places: Schema.Array(OpenBotRoutineResultPlace),
  placesFailed: Schema.Boolean,
});
export type OpenBotRoutineResultConnectionOption = typeof OpenBotRoutineResultConnectionOption.Type;

export const OpenBotRoutineResultDestination = Schema.Struct({
  connectionId: Id,
  platform: OpenBotMessagingPlatform,
  connectionName: Schema.String.check(Schema.isMaxLength(256)),
  placeId: Id,
  placeName: Schema.String.check(Schema.isMaxLength(256)),
});
export type OpenBotRoutineResultDestination = typeof OpenBotRoutineResultDestination.Type;

export const OpenBotRoutineResultDestinationInput = Schema.Struct({
  connectionId: Id,
  placeId: Id,
  placeName: DisplayName,
});
export type OpenBotRoutineResultDestinationInput = typeof OpenBotRoutineResultDestinationInput.Type;

export const OpenBotRoutineResultDelivery = Schema.Struct({
  runId: Id,
  routineId: Id,
  agentId: Id,
  status: OpenBotRoutineResultDeliveryStatus,
  reason: Schema.NullOr(OpenBotRoutineResultDeliveryReason),
  attempts: Schema.Int,
  destination: OpenBotRoutineResultDestination,
  updatedAt: Schema.String,
  sentAt: Schema.NullOr(Schema.String),
});
export type OpenBotRoutineResultDelivery = typeof OpenBotRoutineResultDelivery.Type;

export const OpenBotRoutineResultsSnapshot = Schema.Struct({
  destinations: Schema.Record(Schema.String, OpenBotRoutineResultDestination),
  deliveries: Schema.Array(OpenBotRoutineResultDelivery),
});
export type OpenBotRoutineResultsSnapshot = typeof OpenBotRoutineResultsSnapshot.Type;

export const OpenBotRoutineResultAction = Schema.Union([
  Schema.TaggedStruct("options", {}),
  Schema.TaggedStruct("destination", {
    agentId: Id,
    routineId: Id,
  }),
  Schema.TaggedStruct("setDestination", {
    agentId: Id,
    routineId: Id,
    destination: Schema.NullOr(OpenBotRoutineResultDestinationInput),
  }),
  Schema.TaggedStruct("deliveries", {
    agentId: Id,
    routineId: Id,
  }),
  Schema.TaggedStruct("resend", {
    agentId: Id,
    runId: Id,
  }),
]);
export type OpenBotRoutineResultAction = typeof OpenBotRoutineResultAction.Type;

export const OpenBotRoutineResultResult = Schema.Union([
  Schema.TaggedStruct("options", {
    connections: Schema.Array(OpenBotRoutineResultConnectionOption),
  }),
  Schema.TaggedStruct("destination", {
    destination: Schema.NullOr(OpenBotRoutineResultDestination),
  }),
  Schema.TaggedStruct("deliveries", {
    deliveries: Schema.Array(OpenBotRoutineResultDelivery),
  }),
  Schema.TaggedStruct("resent", {
    runId: Id,
    accepted: Schema.Boolean,
  }),
]);
export type OpenBotRoutineResultResult = typeof OpenBotRoutineResultResult.Type;
