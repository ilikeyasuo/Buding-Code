import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  DEFAULT_ENTERPRISE_QUOTA_LIMITS,
  DEFAULT_PERSONAL_QUOTA_LIMITS,
  DEVICE_MANAGEMENT_LIMITS,
  DeviceEdition,
  DeviceManagementError,
  DeviceManagementSnapshot,
  DeviceQuotaLimits,
  DeviceRemoteAccessPolicy,
  type DeviceConnectionKind,
  type DeviceManagementAction,
  type DeviceManagementMember,
  type DeviceQuotaSummary,
  type ManagedDeviceRecord,
  type ManagedLoginSession,
  type RelayNodeSummary,
} from "../../../../packages/contracts/src/deviceManagement.ts";

export const DEVICE_MANAGEMENT_FILE = "device-management-v1.json";

export interface DeviceManagementHostDescriptor {
  readonly deviceId: string;
  readonly name: string;
  readonly platform: string;
  readonly roleTag?: string;
  readonly ownerUserId?: string;
  readonly ownerLabel?: string;
  readonly desktopReady?: boolean;
  readonly cliReady?: boolean;
  readonly connectionKind?: DeviceConnectionKind;
  readonly createdAt?: string;
}

export interface DeviceManagementPeerSummary {
  readonly deviceId: string;
  readonly name: string;
  readonly platform: string;
  readonly roleTag?: string;
  readonly ownerUserId?: string;
  readonly ownerLabel?: string;
  readonly online: boolean;
  readonly desktopReady: boolean;
  readonly cliReady: boolean;
  readonly connectionKind: DeviceConnectionKind;
  readonly lastSeenAt: string;
  readonly createdAt?: string;
}

export interface DeviceManagementRuntimeCounts {
  readonly bots: number;
  readonly remoteControlDevices: number;
  readonly imBridges: number;
  readonly pairedPeers?: ReadonlyArray<DeviceManagementPeerSummary>;
  readonly loginSessions?: ReadonlyArray<ManagedLoginSession>;
}

export interface DeviceManagementRelayInfo {
  readonly relayUrl: string | null;
  readonly token: string | null;
  readonly currentRelayNodeId?: string | null;
  readonly availableRelayNodes?: ReadonlyArray<RelayNodeSummary>;
  readonly currentSessionId?: string | null;
}

export interface DeviceManagementOrgSummary {
  readonly id: string;
  readonly name: string;
  readonly role?: string;
  readonly members?: ReadonlyArray<DeviceManagementMember>;
}

export interface DeviceManagementFetchResponse {
  readonly status: number;
  readonly json: () => Promise<unknown>;
}

export type DeviceManagementFetch = (
  url: string,
  init?: RequestInit,
) => Promise<DeviceManagementFetchResponse>;

export interface DeviceManagementServiceOptions {
  readonly stateDir: string;
  readonly changed?: () => void;
  readonly now?: () => number;
  readonly currentDevice?: () => DeviceManagementHostDescriptor;
  readonly getRuntimeCounts?: () =>
    | Effect.Effect<DeviceManagementRuntimeCounts>
    | DeviceManagementRuntimeCounts;
  readonly getRelayInfo?: () =>
    | Effect.Effect<DeviceManagementRelayInfo | null>
    | DeviceManagementRelayInfo
    | null;
  readonly getOrganizations?: () =>
    | Effect.Effect<ReadonlyArray<DeviceManagementOrgSummary>>
    | ReadonlyArray<DeviceManagementOrgSummary>;
  readonly fetchImpl?: DeviceManagementFetch;
}

const PersistedDeviceOverride = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  roleTag: Schema.optionalKey(Schema.String),
  assignedMemberIds: Schema.optionalKey(Schema.Array(Schema.String)),
  accessPolicy: Schema.optionalKey(DeviceRemoteAccessPolicy),
});
type PersistedDeviceOverride = typeof PersistedDeviceOverride.Type;

const PersistedDeviceManagementState = Schema.Struct({
  version: Schema.Literal(1),
  edition: DeviceEdition,
  orgId: Schema.NullOr(Schema.String),
  selectedRelayNodeId: Schema.NullOr(Schema.String),
  enterpriseQuotas: DeviceQuotaLimits,
  deviceOverrides: Schema.Record(Schema.String, PersistedDeviceOverride),
  removedDeviceIds: Schema.Array(Schema.String),
  revokedSessionIds: Schema.Array(Schema.String),
  updatedAt: Schema.String,
});
type PersistedDeviceManagementState = typeof PersistedDeviceManagementState.Type;

const PersistedStateJson = Schema.fromJsonString(PersistedDeviceManagementState);
const decodePersistedState = Schema.decodeUnknownEffect(PersistedStateJson);
const encodePersistedState = Schema.encodeEffect(PersistedStateJson);

const decodeSnapshot = Schema.decodeUnknownEffect(DeviceManagementSnapshot);
const HeartbeatResponseSchema = Schema.Struct({
  snapshot: DeviceManagementSnapshot,
});
const decodeHeartbeatResponse = Schema.decodeUnknownEffect(HeartbeatResponseSchema);
const RelayErrorBodySchema = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});
const UnknownJsonString = Schema.fromJsonString(Schema.Unknown);
const encodeUnknownJson = Schema.encodeSync(UnknownJsonString);
const decodeRelayErrorBody = Schema.decodeUnknownEffect(RelayErrorBodySchema);
const decodeRelayErrorBodyOption = Schema.decodeUnknownOption(RelayErrorBodySchema);

const isDeviceManagementError = Schema.is(DeviceManagementError);

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const defaultCurrentDevice = (platform: string): DeviceManagementHostDescriptor => {
  const host = NodeOS.hostname() || "local-host";
  return {
    deviceId: `host:${host.toLowerCase().replace(/[^a-z0-9._-]+/gu, "-")}`,
    name: host,
    platform,
    roleTag: "primary",
    ownerUserId: "local-owner",
    ownerLabel: "Local Owner",
    desktopReady: true,
    cliReady: true,
    connectionKind: "local",
  };
};

function resolveProvider<T>(value: Effect.Effect<T> | T): Effect.Effect<T> {
  return Effect.isEffect(value) ? value : Effect.succeed(value);
}

function defaultPersistedState(now: string): PersistedDeviceManagementState {
  return {
    version: 1,
    edition: "personal",
    orgId: null,
    selectedRelayNodeId: null,
    enterpriseQuotas: { ...DEFAULT_ENTERPRISE_QUOTA_LIMITS },
    deviceOverrides: {},
    removedDeviceIds: [],
    revokedSessionIds: [],
    updatedAt: now,
  };
}

function validateQuotaValue(
  value: number | null | undefined,
  field: string,
): DeviceManagementError | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > DEVICE_MANAGEMENT_LIMITS.maxQuotaValue) {
    return new DeviceManagementError({
      reason: "refused",
      message: `${field} must be an integer between 0 and ${DEVICE_MANAGEMENT_LIMITS.maxQuotaValue}, or null.`,
    });
  }
  return null;
}

function mapRelayHttpError(status: number, body: unknown): DeviceManagementError {
  const parsed = decodeRelayErrorBodyOption(body);
  const code = parsed._tag === "Some" ? (parsed.value.error ?? "") : "";
  const message =
    parsed._tag === "Some" && parsed.value.message
      ? parsed.value.message
      : `Relay request failed with status ${status}.`;
  if (status === 403 || code === "forbidden") {
    return new DeviceManagementError({ reason: "forbidden", message });
  }
  if (status === 404 || code.endsWith("_not_found")) {
    return new DeviceManagementError({ reason: "not_found", message });
  }
  if (status === 409 || code === "quota_exceeded") {
    return new DeviceManagementError({ reason: "quota_exceeded", message });
  }
  return new DeviceManagementError({ reason: "refused", message });
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/u, "");
}

function defaultLocalRelayNodes(relayInfo: DeviceManagementRelayInfo | null): RelayNodeSummary[] {
  if (relayInfo?.availableRelayNodes && relayInfo.availableRelayNodes.length > 0) {
    return relayInfo.availableRelayNodes.map((node) => ({ ...node }));
  }
  if (relayInfo?.relayUrl) {
    let hostLabel = relayInfo.relayUrl;
    try {
      hostLabel = new URL(relayInfo.relayUrl).hostname;
    } catch {
      hostLabel = relayInfo.relayUrl;
    }
    return [
      {
        id: relayInfo.currentRelayNodeId ?? "relay-primary",
        name: hostLabel,
        region: "Configured Relay",
        url: relayInfo.relayUrl,
        assigned: true,
        healthy: false,
        latencyMs: null,
      },
    ];
  }
  return [];
}

export class DeviceManagementService extends Context.Service<
  DeviceManagementService,
  {
    readonly snapshot: () => Effect.Effect<DeviceManagementSnapshot, DeviceManagementError>;
    readonly heartbeat: () => Effect.Effect<DeviceManagementSnapshot, DeviceManagementError>;
    readonly action: (
      input: DeviceManagementAction,
    ) => Effect.Effect<DeviceManagementSnapshot, DeviceManagementError>;
  }
>()("t3/cloud/DeviceManagementService") {}

export const makeDeviceManagementService = Effect.fn("Cloud.makeDeviceManagementService")(
  function* (options: DeviceManagementServiceOptions) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const httpClientOption = yield* Effect.serviceOption(HttpClient.HttpClient);
    const platformOption = yield* Effect.serviceOption(HostProcess.Platform);
    const lock = yield* Semaphore.make(1);

    const nowIso = () =>
      isoFromMs((options.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe())))());
    const statePath = path.join(options.stateDir, DEVICE_MANAGEMENT_FILE);
    const defaultPlatform = platformOption._tag === "Some" ? platformOption.value : "unknown";
    const getHost = options.currentDevice ?? (() => defaultCurrentDevice(defaultPlatform));
    const fetchImpl = options.fetchImpl;

    let state: PersistedDeviceManagementState = defaultPersistedState(nowIso());
    let createdAt = nowIso();

    if (yield* fs.exists(statePath).pipe(Effect.orElseSucceed(() => false))) {
      const raw = yield* fs.readFileString(statePath).pipe(Effect.orElseSucceed(() => ""));
      if (raw.trim().length > 0) {
        const decoded = yield* decodePersistedState(raw).pipe(
          Effect.orElseSucceed(() => null as PersistedDeviceManagementState | null),
        );
        if (decoded !== null) {
          state = {
            ...decoded,
            enterpriseQuotas: { ...decoded.enterpriseQuotas },
            deviceOverrides: { ...decoded.deviceOverrides },
            removedDeviceIds: [...decoded.removedDeviceIds],
            revokedSessionIds: [...decoded.revokedSessionIds],
          };
          createdAt = decoded.updatedAt;
        }
      }
    }

    const persistState = Effect.fn("DeviceManagementService.persistState")(function* () {
      const encoded = yield* encodePersistedState(state).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed to serialize device management state", { cause }),
        ),
        Effect.mapError(
          () =>
            new DeviceManagementError({
              reason: "failed",
              message: "Failed to serialize device management state.",
            }),
        ),
      );
      yield* fs.makeDirectory(options.stateDir, { recursive: true }).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed to prepare device management state directory", { cause }),
        ),
        Effect.mapError(
          () =>
            new DeviceManagementError({
              reason: "failed",
              message: "Failed to prepare device management state directory.",
            }),
        ),
      );
      yield* fs.writeFileString(statePath, `${encoded}\n`).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Failed to write device management state file", { cause }),
        ),
        Effect.mapError(
          () =>
            new DeviceManagementError({
              reason: "failed",
              message: "Failed to write device management state file.",
            }),
        ),
      );
      options.changed?.();
    });

    const loadRuntimeCounts = (): Effect.Effect<DeviceManagementRuntimeCounts> =>
      options.getRuntimeCounts
        ? resolveProvider(options.getRuntimeCounts())
        : Effect.succeed({
            bots: 0,
            remoteControlDevices: 0,
            imBridges: 0,
            pairedPeers: [],
            loginSessions: [],
          });

    const loadRelayInfo = (): Effect.Effect<DeviceManagementRelayInfo | null> =>
      options.getRelayInfo ? resolveProvider(options.getRelayInfo()) : Effect.succeed(null);

    const loadOrganizations = (): Effect.Effect<ReadonlyArray<DeviceManagementOrgSummary>> =>
      options.getOrganizations ? resolveProvider(options.getOrganizations()) : Effect.succeed([]);

    const buildLocalSnapshot = Effect.fn("DeviceManagementService.buildLocalSnapshot")(
      function* (): Effect.fn.Return<DeviceManagementSnapshot> {
        const now = nowIso();
        const host = getHost();
        const counts = yield* loadRuntimeCounts();
        const relayInfo = yield* loadRelayInfo();
        const orgs = yield* loadOrganizations();

        const activeOrg =
          state.edition === "enterprise"
            ? ((state.orgId ? orgs.find((org) => org.id === state.orgId) : undefined) ??
              orgs[0] ??
              null)
            : null;
        const resolvedOrgId =
          state.edition === "enterprise" ? (activeOrg?.id ?? state.orgId ?? null) : null;
        const resolvedOrgName = state.edition === "enterprise" ? (activeOrg?.name ?? null) : null;
        const members: ReadonlyArray<DeviceManagementMember> =
          state.edition === "enterprise" ? (activeOrg?.members ?? []) : [];

        const removedSet = new Set(state.removedDeviceIds);
        const revokedSessionSet = new Set(state.revokedSessionIds);

        const hostOverride = state.deviceOverrides[host.deviceId];
        const currentDeviceRecord: ManagedDeviceRecord = {
          deviceId: host.deviceId,
          name: hostOverride?.name ?? host.name,
          platform: host.platform,
          roleTag: hostOverride?.roleTag ?? host.roleTag ?? "primary",
          ownerUserId: host.ownerUserId ?? "local-owner",
          ownerLabel: host.ownerLabel ?? "Local Owner",
          orgId: resolvedOrgId,
          assignedMemberIds:
            state.edition === "enterprise" ? [...(hostOverride?.assignedMemberIds ?? [])] : [],
          accessPolicy:
            state.edition === "enterprise"
              ? (hostOverride?.accessPolicy ?? "full_control")
              : "full_control",
          online: true,
          desktopReady: host.desktopReady ?? true,
          cliReady: host.cliReady ?? true,
          connectionKind: host.connectionKind ?? "local",
          lastSeenAt: now,
          createdAt: host.createdAt ?? createdAt,
          isCurrentDevice: true,
        };

        const peerRecords: ManagedDeviceRecord[] = [];
        for (const peer of counts.pairedPeers ?? []) {
          if (peer.deviceId === host.deviceId || removedSet.has(peer.deviceId)) continue;
          const override = state.deviceOverrides[peer.deviceId];
          peerRecords.push({
            deviceId: peer.deviceId,
            name: override?.name ?? peer.name,
            platform: peer.platform,
            roleTag: override?.roleTag ?? peer.roleTag ?? "",
            ownerUserId: peer.ownerUserId ?? host.ownerUserId ?? "local-owner",
            ownerLabel: peer.ownerLabel ?? host.ownerLabel ?? "Local Owner",
            orgId: resolvedOrgId,
            assignedMemberIds:
              state.edition === "enterprise" ? [...(override?.assignedMemberIds ?? [])] : [],
            accessPolicy:
              state.edition === "enterprise"
                ? (override?.accessPolicy ?? "full_control")
                : "full_control",
            online: peer.online,
            desktopReady: peer.desktopReady,
            cliReady: peer.cliReady,
            connectionKind: peer.connectionKind,
            lastSeenAt: peer.lastSeenAt,
            createdAt: peer.createdAt ?? peer.lastSeenAt,
            isCurrentDevice: false,
          });
        }

        const devices: ReadonlyArray<ManagedDeviceRecord> = [currentDeviceRecord, ...peerRecords];

        const baseSessions: ReadonlyArray<ManagedLoginSession> =
          counts.loginSessions && counts.loginSessions.length > 0
            ? counts.loginSessions
            : [
                {
                  sessionId: relayInfo?.currentSessionId ?? `local-session:${host.deviceId}`,
                  deviceName: currentDeviceRecord.name,
                  clientSurface: "desktop",
                  ipHint: "127.0.0.1",
                  lastActiveAt: now,
                  current: true,
                },
              ];
        const loginSessions = baseSessions.filter(
          (session) => !revokedSessionSet.has(session.sessionId),
        );

        const limits =
          state.edition === "enterprise" ? state.enterpriseQuotas : DEFAULT_PERSONAL_QUOTA_LIMITS;
        const desktopReadyCount = devices.filter((device) => device.desktopReady).length;
        const quotas: DeviceQuotaSummary = {
          computers: { used: devices.length, limit: limits.computersLimit },
          loginDevices: { used: loginSessions.length, limit: limits.loginDevicesLimit },
          bots: { used: Math.max(0, counts.bots), limit: limits.botsLimit },
          remoteControlDevices: {
            used: Math.max(Math.max(0, counts.remoteControlDevices), desktopReadyCount),
            limit: limits.remoteControlDevicesLimit,
          },
          imBridges: { used: Math.max(0, counts.imBridges), limit: limits.imBridgesLimit },
        };

        const rawNodes = defaultLocalRelayNodes(relayInfo);
        const selectedRelayId =
          state.selectedRelayNodeId !== null &&
          rawNodes.some((node) => node.id === state.selectedRelayNodeId)
            ? state.selectedRelayNodeId
            : (relayInfo?.currentRelayNodeId ??
              rawNodes.find((node) => node.assigned)?.id ??
              rawNodes[0]?.id ??
              null);
        const availableRelayNodes = rawNodes.map((node) => ({
          ...node,
          assigned: selectedRelayId !== null && node.id === selectedRelayId,
        }));
        const relayNode = availableRelayNodes.find((node) => node.assigned) ?? null;

        return {
          edition: state.edition,
          editionStatus: "active",
          validLabel: state.edition === "enterprise" ? "Enterprise · Managed" : "Active · Personal",
          relayNode,
          availableRelayNodes,
          quotas,
          devices,
          loginSessions,
          orgId: resolvedOrgId,
          orgName: resolvedOrgName,
          members,
          source: "local",
        };
      },
    );

    const buildRelayQuery = (relayInfo: DeviceManagementRelayInfo, hostId: string): string => {
      const params = new URLSearchParams();
      params.set("currentDeviceId", hostId);
      if (relayInfo.currentSessionId) {
        params.set("currentSessionId", relayInfo.currentSessionId);
      }
      if (state.edition === "enterprise" && state.orgId) {
        params.set("orgId", state.orgId);
      }
      return params.toString();
    };

    const callRelayJson = Effect.fn("DeviceManagementService.callRelayJson")(function* (input: {
      readonly url: string;
      readonly token: string;
      readonly method: "GET" | "POST";
      readonly body?: unknown;
    }): Effect.fn.Return<
      | { readonly _tag: "ok"; readonly body: unknown }
      | { readonly _tag: "client_error"; readonly error: DeviceManagementError }
      | { readonly _tag: "offline" }
    > {
      let status: number;
      let body: unknown;

      if (fetchImpl !== undefined) {
        const response = yield* Effect.tryPromise({
          try: () =>
            fetchImpl(input.url, {
              method: input.method,
              headers: {
                Authorization: `Bearer ${input.token}`,
                ...(input.body !== undefined ? { "Content-Type": "application/json" } : {}),
              },
              ...(input.body !== undefined ? { body: encodeUnknownJson(input.body) } : {}),
            }),
          catch: () => "offline" as const,
        }).pipe(Effect.option);
        if (response._tag === "None") {
          return { _tag: "offline" as const };
        }
        status = response.value.status;
        body = yield* Effect.tryPromise({
          try: () => response.value.json(),
          catch: () => "invalid_json" as const,
        }).pipe(Effect.orElseSucceed(() => ({}) as unknown));
      } else if (httpClientOption._tag === "Some") {
        let req = (
          input.method === "POST"
            ? HttpClientRequest.post(input.url)
            : HttpClientRequest.get(input.url)
        ).pipe(HttpClientRequest.setHeader("authorization", `Bearer ${input.token}`));
        if (input.body !== undefined) {
          req = HttpClientRequest.bodyText(req, encodeUnknownJson(input.body), "application/json");
        }
        const response = yield* httpClientOption.value.execute(req).pipe(Effect.option);
        if (response._tag === "None") {
          return { _tag: "offline" as const };
        }
        status = response.value.status;
        body = yield* response.value.json.pipe(Effect.orElseSucceed(() => ({}) as unknown));
      } else {
        return { _tag: "offline" as const };
      }

      if (status >= 500 || status === 401) {
        return { _tag: "offline" as const };
      }
      if (status >= 400) {
        const error = yield* decodeRelayErrorBody(body).pipe(
          Effect.map((decoded) => mapRelayHttpError(status, decoded)),
          Effect.orElseSucceed(() => mapRelayHttpError(status, body)),
        );
        return { _tag: "client_error" as const, error };
      }
      return { _tag: "ok" as const, body };
    });

    const syncLocalStateFromRelaySnapshot = (remote: DeviceManagementSnapshot) => {
      state = {
        ...state,
        edition: remote.edition,
        orgId: remote.orgId,
        selectedRelayNodeId: remote.relayNode?.id ?? state.selectedRelayNodeId,
        updatedAt: nowIso(),
      };
    };

    const snapshot = Effect.fn("DeviceManagementService.snapshot")(function* () {
      const relayInfo = yield* loadRelayInfo();
      const host = getHost();
      if (relayInfo?.relayUrl && relayInfo.token) {
        const query = buildRelayQuery(relayInfo, host.deviceId);
        const result = yield* callRelayJson({
          url: `${normalizeBaseUrl(relayInfo.relayUrl)}/v1/device-fleet/snapshot?${query}`,
          token: relayInfo.token,
          method: "GET",
        });
        if (result._tag === "ok") {
          const decoded = yield* decodeSnapshot(result.body).pipe(Effect.option);
          if (decoded._tag === "Some") {
            syncLocalStateFromRelaySnapshot(decoded.value);
            return decoded.value;
          }
        }
      }
      return yield* buildLocalSnapshot();
    });

    const heartbeat = Effect.fn("DeviceManagementService.heartbeat")(function* () {
      const relayInfo = yield* loadRelayInfo();
      const host = getHost();
      const counts = yield* loadRuntimeCounts();
      if (relayInfo?.relayUrl && relayInfo.token) {
        const hostOverride = state.deviceOverrides[host.deviceId];
        const result = yield* callRelayJson({
          url: `${normalizeBaseUrl(relayInfo.relayUrl)}/v1/device-fleet/heartbeat`,
          token: relayInfo.token,
          method: "POST",
          body: {
            deviceId: host.deviceId,
            name: hostOverride?.name ?? host.name,
            platform: host.platform,
            roleTag: hostOverride?.roleTag ?? host.roleTag ?? "primary",
            orgId: state.edition === "enterprise" ? state.orgId : null,
            online: true,
            desktopReady: host.desktopReady ?? true,
            cliReady: host.cliReady ?? true,
            connectionKind: host.connectionKind ?? "relay",
            botsCount: Math.max(0, counts.bots),
            remoteControlDevicesCount: Math.max(0, counts.remoteControlDevices),
            imBridgesCount: Math.max(0, counts.imBridges),
            ...(relayInfo.currentSessionId
              ? { sessionId: relayInfo.currentSessionId, clientSurface: "desktop" as const }
              : {}),
          },
        });
        if (result._tag === "client_error") {
          return yield* result.error;
        }
        if (result._tag === "ok") {
          const decoded = yield* decodeHeartbeatResponse(result.body).pipe(Effect.option);
          if (decoded._tag === "Some") {
            syncLocalStateFromRelaySnapshot(decoded.value.snapshot);
            return decoded.value.snapshot;
          }
        }
      }
      return yield* buildLocalSnapshot();
    });

    const applyLocalAction = Effect.fn("DeviceManagementService.applyLocalAction")(function* (
      input: DeviceManagementAction,
    ): Effect.fn.Return<DeviceManagementSnapshot, DeviceManagementError> {
      const now = nowIso();
      switch (input._tag) {
        case "refresh":
          return yield* buildLocalSnapshot();

        case "setEdition": {
          if (input.edition === "personal") {
            state = {
              ...state,
              edition: "personal",
              orgId: null,
              updatedAt: now,
            };
            yield* persistState();
            return yield* buildLocalSnapshot();
          }

          const orgs = yield* loadOrganizations();
          const requestedOrgId = input.orgId ?? state.orgId ?? orgs[0]?.id ?? null;
          if (orgs.length > 0 && input.orgId !== undefined && input.orgId !== null) {
            const exists = orgs.some((org) => org.id === input.orgId);
            if (!exists) {
              return yield* new DeviceManagementError({
                reason: "not_found",
                message: `Organization "${input.orgId}" was not found.`,
              });
            }
          }
          state = {
            ...state,
            edition: "enterprise",
            orgId: requestedOrgId,
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }

        case "selectRelayNode": {
          const relayInfo = yield* loadRelayInfo();
          const nodes = defaultLocalRelayNodes(relayInfo);
          if (nodes.length > 0 && !nodes.some((node) => node.id === input.relayNodeId)) {
            return yield* new DeviceManagementError({
              reason: "not_found",
              message: `Relay node "${input.relayNodeId}" was not found.`,
            });
          }
          state = {
            ...state,
            selectedRelayNodeId: input.relayNodeId,
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }

        case "renameDevice": {
          const current = yield* buildLocalSnapshot();
          const target = current.devices.find((device) => device.deviceId === input.deviceId);
          if (!target) {
            return yield* new DeviceManagementError({
              reason: "not_found",
              message: `Device "${input.deviceId}" was not found.`,
            });
          }
          const trimmedName = input.name.trim();
          if (trimmedName.length === 0) {
            return yield* new DeviceManagementError({
              reason: "refused",
              message: "Device name cannot be empty.",
            });
          }
          const existing = state.deviceOverrides[input.deviceId] ?? {};
          state = {
            ...state,
            deviceOverrides: {
              ...state.deviceOverrides,
              [input.deviceId]: {
                ...existing,
                name: trimmedName,
                ...(input.roleTag !== undefined ? { roleTag: input.roleTag.trim() } : {}),
              },
            },
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }

        case "removeDevice": {
          const current = yield* buildLocalSnapshot();
          const target = current.devices.find((device) => device.deviceId === input.deviceId);
          if (!target) {
            return yield* new DeviceManagementError({
              reason: "not_found",
              message: `Device "${input.deviceId}" was not found.`,
            });
          }
          if (target.isCurrentDevice) {
            return yield* new DeviceManagementError({
              reason: "refused",
              message: "Cannot remove the current host device in local mode.",
            });
          }
          const nextOverrides = { ...state.deviceOverrides };
          delete nextOverrides[input.deviceId];
          state = {
            ...state,
            deviceOverrides: nextOverrides,
            removedDeviceIds: [...new Set([...state.removedDeviceIds, input.deviceId])],
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }

        case "assignDeviceMembers": {
          if (state.edition !== "enterprise") {
            return yield* new DeviceManagementError({
              reason: "refused",
              message:
                "Switch to Enterprise edition before assigning device members or access policies.",
            });
          }
          const current = yield* buildLocalSnapshot();
          const target = current.devices.find((device) => device.deviceId === input.deviceId);
          if (!target) {
            return yield* new DeviceManagementError({
              reason: "not_found",
              message: `Device "${input.deviceId}" was not found.`,
            });
          }
          if (input.memberIds.length > DEVICE_MANAGEMENT_LIMITS.maxAssignedMembers) {
            return yield* new DeviceManagementError({
              reason: "refused",
              message: "Assigned member list exceeds maximum allowed count.",
            });
          }
          const dedupedMembers = [...new Set(input.memberIds.map((id) => id.trim()))].filter(
            (id) => id.length > 0,
          );
          if (current.members.length > 0) {
            const memberIds = new Set(current.members.map((member) => member.userId));
            const invalidMember = dedupedMembers.find((id) => !memberIds.has(id));
            if (invalidMember !== undefined) {
              return yield* new DeviceManagementError({
                reason: "refused",
                message: `Member "${invalidMember}" does not belong to the active organization.`,
              });
            }
          }
          const existing = state.deviceOverrides[input.deviceId] ?? {};
          state = {
            ...state,
            deviceOverrides: {
              ...state.deviceOverrides,
              [input.deviceId]: {
                ...existing,
                assignedMemberIds: dedupedMembers,
                accessPolicy: input.accessPolicy,
              },
            },
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }

        case "setEnterpriseQuotas": {
          if (state.edition !== "enterprise") {
            return yield* new DeviceManagementError({
              reason: "refused",
              message: "Switch to Enterprise edition before configuring organization quotas.",
            });
          }
          const validationErrors = [
            validateQuotaValue(input.computersLimit, "computersLimit"),
            validateQuotaValue(input.loginDevicesLimit, "loginDevicesLimit"),
            validateQuotaValue(input.botsLimit, "botsLimit"),
            validateQuotaValue(input.remoteControlDevicesLimit, "remoteControlDevicesLimit"),
            validateQuotaValue(input.imBridgesLimit, "imBridgesLimit"),
          ];
          const firstError = validationErrors.find((err) => err !== null);
          if (firstError) {
            return yield* firstError;
          }
          state = {
            ...state,
            enterpriseQuotas: {
              computersLimit:
                input.computersLimit !== undefined
                  ? input.computersLimit
                  : state.enterpriseQuotas.computersLimit,
              loginDevicesLimit:
                input.loginDevicesLimit !== undefined
                  ? input.loginDevicesLimit
                  : state.enterpriseQuotas.loginDevicesLimit,
              botsLimit:
                input.botsLimit !== undefined ? input.botsLimit : state.enterpriseQuotas.botsLimit,
              remoteControlDevicesLimit:
                input.remoteControlDevicesLimit !== undefined
                  ? input.remoteControlDevicesLimit
                  : state.enterpriseQuotas.remoteControlDevicesLimit,
              imBridgesLimit:
                input.imBridgesLimit !== undefined
                  ? input.imBridgesLimit
                  : state.enterpriseQuotas.imBridgesLimit,
            },
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }

        case "revokeLoginSession": {
          const current = yield* buildLocalSnapshot();
          const exists = current.loginSessions.some(
            (session) => session.sessionId === input.sessionId,
          );
          if (!exists) {
            return yield* new DeviceManagementError({
              reason: "not_found",
              message: `Login session "${input.sessionId}" was not found.`,
            });
          }
          state = {
            ...state,
            revokedSessionIds: [...new Set([...state.revokedSessionIds, input.sessionId])],
            updatedAt: now,
          };
          yield* persistState();
          return yield* buildLocalSnapshot();
        }
      }
    });

    const action = Effect.fn("DeviceManagementService.action")(function* (
      input: DeviceManagementAction,
    ) {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const relayInfo = yield* loadRelayInfo();
          const host = getHost();
          if (relayInfo?.relayUrl && relayInfo.token) {
            const query = buildRelayQuery(relayInfo, host.deviceId);
            const result = yield* callRelayJson({
              url: `${normalizeBaseUrl(relayInfo.relayUrl)}/v1/device-fleet/action?${query}`,
              token: relayInfo.token,
              method: "POST",
              body: input,
            });
            if (result._tag === "client_error") {
              return yield* result.error;
            }
            if (result._tag === "ok") {
              const decoded = yield* decodeSnapshot(result.body).pipe(Effect.option);
              if (decoded._tag === "Some") {
                syncLocalStateFromRelaySnapshot(decoded.value);
                yield* persistState();
                return decoded.value;
              }
            }
          }
          return yield* applyLocalAction(input);
        }).pipe(
          Effect.mapError((error) =>
            isDeviceManagementError(error)
              ? error
              : new DeviceManagementError({
                  reason: "failed",
                  message: "Device management action failed.",
                }),
          ),
        ),
      );
    });

    return DeviceManagementService.of({
      snapshot,
      heartbeat,
      action,
    });
  },
);
