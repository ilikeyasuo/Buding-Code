import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const DEVICE_MANAGEMENT_LIMITS = {
  deviceName: 128,
  roleTag: 64,
  maxQuotaValue: 100_000,
  maxAssignedMembers: 500,
} as const;

const DEVICE_EDITIONS = ["personal", "enterprise"] as const;
export const DeviceEdition = Schema.Literals(DEVICE_EDITIONS);
export type DeviceEdition = typeof DeviceEdition.Type;

const DEVICE_REMOTE_ACCESS_POLICIES = ["full_control", "view_only", "cli_only", "denied"] as const;
export const DeviceRemoteAccessPolicy = Schema.Literals(DEVICE_REMOTE_ACCESS_POLICIES);
export type DeviceRemoteAccessPolicy = typeof DeviceRemoteAccessPolicy.Type;

const DEVICE_CONNECTION_KINDS = ["local", "tailscale", "p2p", "relay"] as const;
export const DeviceConnectionKind = Schema.Literals(DEVICE_CONNECTION_KINDS);
export type DeviceConnectionKind = typeof DeviceConnectionKind.Type;

const MANAGED_LOGIN_CLIENT_SURFACES = ["desktop", "web", "mobile", "cli"] as const;
export const ManagedLoginClientSurface = Schema.Literals(MANAGED_LOGIN_CLIENT_SURFACES);
export type ManagedLoginClientSurface = typeof ManagedLoginClientSurface.Type;

export const RelayNodeSummary = Schema.Struct({
  id: Id,
  name: Schema.String.check(Schema.isMaxLength(191)),
  region: Schema.String.check(Schema.isMaxLength(128)),
  url: Schema.String.check(Schema.isMaxLength(1024)),
  assigned: Schema.Boolean,
  healthy: Schema.Boolean,
  latencyMs: Schema.NullOr(Schema.Number),
});
export type RelayNodeSummary = typeof RelayNodeSummary.Type;

export const DeviceQuotaMetric = Schema.Struct({
  used: Schema.Int,
  limit: Schema.NullOr(Schema.Int),
});
export type DeviceQuotaMetric = typeof DeviceQuotaMetric.Type;

export const DeviceQuotaSummary = Schema.Struct({
  computers: DeviceQuotaMetric,
  loginDevices: DeviceQuotaMetric,
  bots: DeviceQuotaMetric,
  remoteControlDevices: DeviceQuotaMetric,
  imBridges: DeviceQuotaMetric,
});
export type DeviceQuotaSummary = typeof DeviceQuotaSummary.Type;

export const DeviceQuotaLimits = Schema.Struct({
  computersLimit: Schema.NullOr(Schema.Int),
  loginDevicesLimit: Schema.NullOr(Schema.Int),
  botsLimit: Schema.NullOr(Schema.Int),
  remoteControlDevicesLimit: Schema.NullOr(Schema.Int),
  imBridgesLimit: Schema.NullOr(Schema.Int),
});
export type DeviceQuotaLimits = typeof DeviceQuotaLimits.Type;

export const DEFAULT_PERSONAL_QUOTA_LIMITS: DeviceQuotaLimits = {
  computersLimit: 3,
  loginDevicesLimit: 5,
  botsLimit: 10,
  remoteControlDevicesLimit: 3,
  imBridgesLimit: 5,
};

export const DEFAULT_ENTERPRISE_QUOTA_LIMITS: DeviceQuotaLimits = {
  computersLimit: null,
  loginDevicesLimit: null,
  botsLimit: null,
  remoteControlDevicesLimit: null,
  imBridgesLimit: null,
};

export const ManagedDeviceRecord = Schema.Struct({
  deviceId: Id,
  name: Schema.String.check(Schema.isMaxLength(DEVICE_MANAGEMENT_LIMITS.deviceName)),
  platform: Schema.String.check(Schema.isMaxLength(64)),
  roleTag: Schema.String.check(Schema.isMaxLength(DEVICE_MANAGEMENT_LIMITS.roleTag)),
  ownerUserId: Schema.String.check(Schema.isMaxLength(256)),
  ownerLabel: Schema.String.check(Schema.isMaxLength(191)),
  orgId: Schema.NullOr(Id),
  assignedMemberIds: Schema.Array(Id),
  accessPolicy: DeviceRemoteAccessPolicy,
  online: Schema.Boolean,
  desktopReady: Schema.Boolean,
  cliReady: Schema.Boolean,
  connectionKind: DeviceConnectionKind,
  lastSeenAt: Schema.String,
  createdAt: Schema.String,
  isCurrentDevice: Schema.Boolean,
});
export type ManagedDeviceRecord = typeof ManagedDeviceRecord.Type;

export const ManagedLoginSession = Schema.Struct({
  sessionId: Id,
  deviceName: Schema.String.check(Schema.isMaxLength(191)),
  clientSurface: ManagedLoginClientSurface,
  ipHint: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  lastActiveAt: Schema.String,
  current: Schema.Boolean,
});
export type ManagedLoginSession = typeof ManagedLoginSession.Type;

export const DeviceManagementMember = Schema.Struct({
  userId: Id,
  label: Schema.String.check(Schema.isMaxLength(191)),
  role: Schema.String.check(Schema.isMaxLength(64)),
});
export type DeviceManagementMember = typeof DeviceManagementMember.Type;

export const DeviceManagementSnapshot = Schema.Struct({
  edition: DeviceEdition,
  editionStatus: Schema.Literal("active"),
  validLabel: Schema.String.check(Schema.isMaxLength(191)),
  relayNode: Schema.NullOr(RelayNodeSummary),
  availableRelayNodes: Schema.Array(RelayNodeSummary),
  quotas: DeviceQuotaSummary,
  devices: Schema.Array(ManagedDeviceRecord),
  loginSessions: Schema.Array(ManagedLoginSession),
  orgId: Schema.NullOr(Id),
  orgName: Schema.NullOr(Schema.String.check(Schema.isMaxLength(191))),
  members: Schema.Array(DeviceManagementMember),
  source: Schema.Literals(["relay", "local"]),
});
export type DeviceManagementSnapshot = typeof DeviceManagementSnapshot.Type;

export const DeviceManagementAction = Schema.Union([
  Schema.TaggedStruct("setEdition", {
    edition: DeviceEdition,
    orgId: Schema.optionalKey(Schema.NullOr(Id)),
  }),
  Schema.TaggedStruct("selectRelayNode", {
    relayNodeId: Id,
  }),
  Schema.TaggedStruct("renameDevice", {
    deviceId: Id,
    name: Schema.NonEmptyString.check(Schema.isMaxLength(DEVICE_MANAGEMENT_LIMITS.deviceName)),
    roleTag: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(DEVICE_MANAGEMENT_LIMITS.roleTag)),
    ),
  }),
  Schema.TaggedStruct("removeDevice", {
    deviceId: Id,
  }),
  Schema.TaggedStruct("assignDeviceMembers", {
    deviceId: Id,
    memberIds: Schema.Array(Id),
    accessPolicy: DeviceRemoteAccessPolicy,
  }),
  Schema.TaggedStruct("setEnterpriseQuotas", {
    computersLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    loginDevicesLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    botsLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    remoteControlDevicesLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    imBridgesLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
  Schema.TaggedStruct("revokeLoginSession", {
    sessionId: Id,
  }),
  Schema.TaggedStruct("refresh", {}),
]);
export type DeviceManagementAction = typeof DeviceManagementAction.Type;

export const DeviceFleetHeartbeatInput = Schema.Struct({
  deviceId: Id,
  name: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(DEVICE_MANAGEMENT_LIMITS.deviceName)),
  ),
  platform: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  roleTag: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(DEVICE_MANAGEMENT_LIMITS.roleTag)),
  ),
  orgId: Schema.optionalKey(Schema.NullOr(Id)),
  online: Schema.optionalKey(Schema.Boolean),
  desktopReady: Schema.optionalKey(Schema.Boolean),
  cliReady: Schema.optionalKey(Schema.Boolean),
  connectionKind: Schema.optionalKey(DeviceConnectionKind),
  botsCount: Schema.optionalKey(Schema.Int),
  remoteControlDevicesCount: Schema.optionalKey(Schema.Int),
  imBridgesCount: Schema.optionalKey(Schema.Int),
  sessionId: Schema.optionalKey(Id),
  clientSurface: Schema.optionalKey(ManagedLoginClientSurface),
  ipHint: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(128)))),
});
export type DeviceFleetHeartbeatInput = typeof DeviceFleetHeartbeatInput.Type;

export class DeviceManagementError extends Schema.TaggedError<DeviceManagementError>()(
  "DeviceManagementError",
  {
    reason: Schema.Literals(["refused", "forbidden", "not_found", "quota_exceeded", "failed"]),
    message: Schema.String,
  },
) {}
