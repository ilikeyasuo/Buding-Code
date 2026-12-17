import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type {
  DeviceManagementSnapshot,
  RelayNodeSummary,
} from "../../../../packages/contracts/src/deviceManagement.ts";
import {
  DEVICE_MANAGEMENT_FILE,
  makeDeviceManagementService,
  type DeviceManagementFetch,
} from "./DeviceManagementService.ts";

const RELAY_NODES: ReadonlyArray<RelayNodeSummary> = [
  {
    id: "relay-hk",
    name: "Hong Kong Edge",
    region: "ap-east-1",
    url: "https://relay-hk.buding.test",
    assigned: true,
    healthy: true,
    latencyMs: 28,
  },
  {
    id: "relay-sg",
    name: "Singapore Edge",
    region: "ap-southeast-1",
    url: "https://relay-sg.buding.test",
    assigned: false,
    healthy: true,
    latencyMs: 52,
  },
];

describe("DeviceManagementService", () => {
  it.effect(
    "runs in local mode with live runtime counts, personal quotas, mutations, and persistence",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-mgmt-" });
          let changeCount = 0;

          const makeService = () =>
            makeDeviceManagementService({
              stateDir,
              changed: () => {
                changeCount += 1;
              },
              currentDevice: () => ({
                deviceId: "host-mac-studio",
                name: "Mac Studio",
                platform: "darwin",
                roleTag: "primary",
                ownerUserId: "user-alice",
                ownerLabel: "alice@acme.test",
                desktopReady: true,
                cliReady: true,
                connectionKind: "local",
              }),
              getRuntimeCounts: () => ({
                bots: 4,
                remoteControlDevices: 2,
                imBridges: 3,
                pairedPeers: [
                  {
                    deviceId: "peer-mbp",
                    name: "MacBook Pro",
                    platform: "darwin",
                    online: true,
                    desktopReady: true,
                    cliReady: true,
                    connectionKind: "tailscale",
                    lastSeenAt: "2026-12-17T10:00:00.000Z",
                  },
                ],
                loginSessions: [
                  {
                    sessionId: "sess-local-1",
                    deviceName: "Mac Studio",
                    clientSurface: "desktop",
                    ipHint: "127.0.0.1",
                    lastActiveAt: "2026-12-17T10:00:00.000Z",
                    current: true,
                  },
                  {
                    sessionId: "sess-mobile-2",
                    deviceName: "iPhone 16 Pro",
                    clientSurface: "mobile",
                    ipHint: "192.168.1.42",
                    lastActiveAt: "2026-12-17T09:55:00.000Z",
                    current: false,
                  },
                ],
              }),
              getRelayInfo: () => ({
                relayUrl: null,
                token: null,
                currentRelayNodeId: "relay-hk",
                availableRelayNodes: RELAY_NODES,
              }),
            });

          const service = yield* makeService();
          const initial = yield* service.snapshot();

          expect(initial.source).toBe("local");
          expect(initial.edition).toBe("personal");
          expect(initial.editionStatus).toBe("active");
          expect(initial.relayNode?.id).toBe("relay-hk");
          expect(initial.devices).toHaveLength(2);
          expect(initial.loginSessions).toHaveLength(2);
          expect(initial.quotas).toEqual({
            computers: { used: 2, limit: 3 },
            loginDevices: { used: 2, limit: 5 },
            bots: { used: 4, limit: 10 },
            remoteControlDevices: { used: 2, limit: 3 },
            imBridges: { used: 3, limit: 5 },
          });

          // Enterprise-only actions are refused in Personal edition.
          const refusedAssign = yield* service
            .action({
              _tag: "assignDeviceMembers",
              deviceId: "peer-mbp",
              memberIds: ["user-bob"],
              accessPolicy: "cli_only",
            })
            .pipe(Effect.flip);
          expect(refusedAssign.reason).toBe("refused");

          const refusedQuotas = yield* service
            .action({ _tag: "setEnterpriseQuotas", computersLimit: 20 })
            .pipe(Effect.flip);
          expect(refusedQuotas.reason).toBe("refused");

          // Rename current device, switch relay node, revoke mobile session, remove paired peer.
          const renamed = yield* service.action({
            _tag: "renameDevice",
            deviceId: "host-mac-studio",
            name: "Design Workstation",
            roleTag: "studio",
          });
          expect(renamed.devices[0]?.name).toBe("Design Workstation");
          expect(renamed.devices[0]?.roleTag).toBe("studio");

          const switchedRelay = yield* service.action({
            _tag: "selectRelayNode",
            relayNodeId: "relay-sg",
          });
          expect(switchedRelay.relayNode?.id).toBe("relay-sg");

          const revoked = yield* service.action({
            _tag: "revokeLoginSession",
            sessionId: "sess-mobile-2",
          });
          expect(revoked.loginSessions.map((s) => s.sessionId)).toEqual(["sess-local-1"]);

          // Current device cannot be removed locally; paired peer can.
          const cannotRemoveCurrent = yield* service
            .action({ _tag: "removeDevice", deviceId: "host-mac-studio" })
            .pipe(Effect.flip);
          expect(cannotRemoveCurrent.reason).toBe("refused");

          const removedPeer = yield* service.action({
            _tag: "removeDevice",
            deviceId: "peer-mbp",
          });
          expect(removedPeer.devices.map((d) => d.deviceId)).toEqual(["host-mac-studio"]);
          expect(changeCount).toBeGreaterThanOrEqual(4);

          // Reload from disk and confirm persisted state survives restart.
          expect(yield* fs.exists(path.join(stateDir, DEVICE_MANAGEMENT_FILE))).toBe(true);
          const reloaded = yield* makeService();
          const persistedSnap = yield* reloaded.snapshot();
          expect(persistedSnap.relayNode?.id).toBe("relay-sg");
          expect(persistedSnap.devices).toHaveLength(1);
          expect(persistedSnap.devices[0]?.name).toBe("Design Workstation");
          expect(persistedSnap.devices[0]?.roleTag).toBe("studio");
          expect(persistedSnap.loginSessions).toHaveLength(1);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces enterprise edition binding, member assignment, access policies, and org quotas",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-ent-" });

          const service = yield* makeDeviceManagementService({
            stateDir,
            currentDevice: () => ({
              deviceId: "build-01",
              name: "Build Host 01",
              platform: "linux",
            }),
            getOrganizations: () => [
              {
                id: "org-acme",
                name: "Acme Engineering",
                role: "owner",
                members: [
                  { userId: "user-alice", label: "alice@acme.test", role: "owner" },
                  { userId: "user-bob", label: "bob@acme.test", role: "member" },
                ],
              },
            ],
          });

          const entSnap = yield* service.action({
            _tag: "setEdition",
            edition: "enterprise",
            orgId: "org-acme",
          });
          expect(entSnap.edition).toBe("enterprise");
          expect(entSnap.orgId).toBe("org-acme");
          expect(entSnap.orgName).toBe("Acme Engineering");
          expect(entSnap.members).toHaveLength(2);
          expect(entSnap.quotas.computers.limit).toBeNull();
          expect(entSnap.quotas.bots.limit).toBeNull();

          // Assigning valid org members + access policy succeeds.
          const assigned = yield* service.action({
            _tag: "assignDeviceMembers",
            deviceId: "build-01",
            memberIds: ["user-bob", "user-bob"],
            accessPolicy: "cli_only",
          });
          expect(assigned.devices[0]?.assignedMemberIds).toEqual(["user-bob"]);
          expect(assigned.devices[0]?.accessPolicy).toBe("cli_only");

          // Assigning unknown member fails validation.
          const badMember = yield* service
            .action({
              _tag: "assignDeviceMembers",
              deviceId: "build-01",
              memberIds: ["user-outsider"],
              accessPolicy: "view_only",
            })
            .pipe(Effect.flip);
          expect(badMember.reason).toBe("refused");

          // Configure org quotas, reject negative values, and reset back to unlimited.
          const badQuota = yield* service
            .action({ _tag: "setEnterpriseQuotas", botsLimit: -5 })
            .pipe(Effect.flip);
          expect(badQuota.reason).toBe("refused");

          const limited = yield* service.action({
            _tag: "setEnterpriseQuotas",
            computersLimit: 25,
            botsLimit: 100,
            imBridgesLimit: 40,
          });
          expect(limited.quotas.computers.limit).toBe(25);
          expect(limited.quotas.bots.limit).toBe(100);
          expect(limited.quotas.imBridges.limit).toBe(40);
          expect(limited.quotas.loginDevices.limit).toBeNull();

          const backToPersonal = yield* service.action({
            _tag: "setEdition",
            edition: "personal",
          });
          expect(backToPersonal.edition).toBe("personal");
          expect(backToPersonal.orgId).toBeNull();
          expect(backToPersonal.quotas.computers.limit).toBe(3);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "syncs with relay-node when configured, propagates RBAC errors, and falls back when offline",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-device-relay-" });

          const relaySnapshot: DeviceManagementSnapshot = {
            edition: "enterprise",
            editionStatus: "active",
            validLabel: "Enterprise · Managed",
            relayNode: RELAY_NODES[0] ?? null,
            availableRelayNodes: [...RELAY_NODES],
            quotas: {
              computers: { used: 3, limit: null },
              loginDevices: { used: 4, limit: null },
              bots: { used: 9, limit: null },
              remoteControlDevices: { used: 3, limit: null },
              imBridges: { used: 5, limit: null },
            },
            devices: [
              {
                deviceId: "host-mac-studio",
                name: "Relay Mac Studio",
                platform: "darwin",
                roleTag: "prod",
                ownerUserId: "user-alice",
                ownerLabel: "alice@acme.test",
                orgId: "org-acme",
                assignedMemberIds: ["user-bob"],
                accessPolicy: "full_control",
                online: true,
                desktopReady: true,
                cliReady: true,
                connectionKind: "relay",
                lastSeenAt: "2026-12-17T10:00:00.000Z",
                createdAt: "2026-12-17T08:00:00.000Z",
                isCurrentDevice: true,
              },
            ],
            loginSessions: [],
            orgId: "org-acme",
            orgName: "Acme Cloud",
            members: [{ userId: "user-alice", label: "alice@acme.test", role: "owner" }],
            source: "relay",
          };

          let mode: "ok" | "forbidden" | "offline" = "ok";
          const seenUrls: string[] = [];

          const fetchImpl: DeviceManagementFetch = async (url) => {
            seenUrls.push(url);
            if (mode === "offline") {
              throw new Error("ECONNREFUSED");
            }
            if (mode === "forbidden") {
              return {
                status: 403,
                json: async () => ({
                  error: "forbidden",
                  message: "Only organization admins can update enterprise quotas.",
                }),
              };
            }
            if (url.includes("/heartbeat")) {
              return {
                status: 200,
                json: async () => ({ snapshot: relaySnapshot }),
              };
            }
            return {
              status: 200,
              json: async () => relaySnapshot,
            };
          };

          const service = yield* makeDeviceManagementService({
            stateDir,
            currentDevice: () => ({
              deviceId: "host-mac-studio",
              name: "Local Mac Studio",
              platform: "darwin",
            }),
            getRelayInfo: () => ({
              relayUrl: "https://relay-hk.buding.test",
              token: "bearer-token-123",
              availableRelayNodes: RELAY_NODES,
            }),
            fetchImpl,
          });

          const remoteSnap = yield* service.snapshot();
          expect(remoteSnap.source).toBe("relay");
          expect(remoteSnap.orgName).toBe("Acme Cloud");
          expect(seenUrls[0]).toContain("/v1/device-fleet/snapshot");

          const hbSnap = yield* service.heartbeat();
          expect(hbSnap.source).toBe("relay");
          expect(seenUrls[1]).toContain("/v1/device-fleet/heartbeat");

          // Relay 403 RBAC errors surface as forbidden instead of falling back locally.
          mode = "forbidden";
          const forbiddenErr = yield* service
            .action({ _tag: "setEnterpriseQuotas", computersLimit: 50 })
            .pipe(Effect.flip);
          expect(forbiddenErr.reason).toBe("forbidden");

          // Offline relay gracefully falls back to local snapshot.
          mode = "offline";
          const fallbackSnap = yield* service.snapshot();
          expect(fallbackSnap.source).toBe("local");
          expect(fallbackSnap.devices).toHaveLength(1);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
