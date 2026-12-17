import { describe, expect, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";

import * as RelayIdentityVerifier from "t3code-relay/src/auth/RelayIdentityVerifier.ts";

import type { DeviceManagementSnapshot } from "../../../../packages/contracts/src/deviceManagement.ts";
import * as OpenBotAuth from "../openbot/OpenBotAuth.ts";
import { encodeJson } from "../openbot/OpenBotJson.ts";
import * as OpenBotOrganizations from "../openbot/OpenBotOrganizations.ts";
import * as OpenBotStore from "../openbot/OpenBotStore.ts";
import * as DeviceFleetStore from "./DeviceFleetStore.ts";

const PUBLIC_URL = "https://relay-hk.buding.test";

function makeTestHarness() {
  const oidcTokens: Readonly<Record<string, string>> = {
    "oidc-alice": "user-alice",
    "oidc-bob": "user-bob",
    "oidc-carol": "user-carol",
  };

  const verifier = RelayIdentityVerifier.RelayIdentityVerifier.of({
    verifyClientBearer: (token) => {
      const sub = oidcTokens[token];
      return sub !== undefined
        ? Effect.succeed({ sub, mode: "oidc_bearer" })
        : Effect.fail(new RelayIdentityVerifier.RelayIdentityVerificationFailed({ cause: "bad" }));
    },
    verifyExchangeSubject: (token) => {
      const sub = oidcTokens[token];
      return sub !== undefined
        ? Effect.succeed({ sub, mode: "oidc_bearer" })
        : Effect.fail(new RelayIdentityVerifier.RelayIdentityVerificationFailed({ cause: "bad" }));
    },
  });

  const baseDeps = Layer.mergeAll(
    OpenBotStore.layerMemory,
    DeviceFleetStore.layerMemory,
    Digest.layerWebCrypto,
    SecureRandom.layerWebCrypto,
    Layer.succeed(RelayIdentityVerifier.RelayIdentityVerifier, verifier),
  );

  const authLayer = OpenBotAuth.layer.pipe(Layer.provide(baseDeps));
  const orgLayer = OpenBotOrganizations.layer.pipe(Layer.provide(baseDeps));
  const serviceDeps = Layer.mergeAll(baseDeps, authLayer, orgLayer);

  const routes = Layer.mergeAll(
    OpenBotOrganizations.layerRoutes,
    DeviceFleetStore.layerRoutesWithServices({
      publicUrl: PUBLIC_URL,
      availableRelayNodes: [
        {
          id: "relay-hk",
          name: "Hong Kong Edge",
          region: "ap-east-1",
          url: PUBLIC_URL,
          assigned: true,
          healthy: true,
          latencyMs: 24,
        },
        {
          id: "relay-us",
          name: "US West Edge",
          region: "us-west-1",
          url: "https://relay-us.buding.test",
          assigned: false,
          healthy: true,
          latencyMs: 142,
        },
      ],
    }),
  ).pipe(Layer.provide(serviceDeps));

  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });

  const json = <T = Record<string, unknown>>(path: string, init?: RequestInit) =>
    Effect.promise(async () => {
      const response = await handler(new Request(`${PUBLIC_URL}${path}`, init));
      return {
        status: response.status,
        body: (await response.json()) as T,
      };
    });

  return {
    json,
    dispose: () => Effect.promise(() => dispose()),
  };
}

const bearer = (token: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${token}`,
  ...extra,
});

const jsonInit = (
  method: string,
  payload: unknown,
  token?: string,
  extra: Record<string, string> = {},
): RequestInit => ({
  method,
  headers: {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  },
  body: encodeJson(payload),
});

describe("DeviceFleetStore relay HTTP routes", () => {
  it.effect("manages personal device fleet, quotas, relay selection, and login sessions", () =>
    Effect.gen(function* () {
      const app = makeTestHarness();
      try {
        const unauth = yield* app.json("/v1/device-fleet/snapshot");
        expect(unauth.status).toBe(401);

        const initial = yield* app.json<DeviceManagementSnapshot>("/v1/device-fleet/snapshot", {
          headers: bearer("oidc-alice"),
        });
        expect(initial.status).toBe(200);
        expect(initial.body.edition).toBe("personal");
        expect(initial.body.editionStatus).toBe("active");
        expect(initial.body.source).toBe("relay");
        expect(initial.body.relayNode?.id).toBe("relay-hk");
        expect(initial.body.availableRelayNodes).toHaveLength(2);
        expect(initial.body.quotas.computers).toEqual({ used: 0, limit: 3 });

        // Heartbeat registers devices and login sessions with live metric counts.
        const hb1 = yield* app.json<{ snapshot: DeviceManagementSnapshot }>(
          "/v1/device-fleet/heartbeat",
          jsonInit(
            "POST",
            {
              deviceId: "mac-studio",
              name: "Alice Mac Studio",
              platform: "darwin",
              roleTag: "primary",
              online: true,
              desktopReady: true,
              cliReady: true,
              connectionKind: "relay",
              botsCount: 3,
              remoteControlDevicesCount: 1,
              imBridgesCount: 2,
              sessionId: "sess-desktop-1",
              clientSurface: "desktop",
              ipHint: "10.0.0.12",
            },
            "oidc-alice",
          ),
        );
        expect(hb1.status).toBe(200);
        expect(hb1.body.snapshot.devices).toHaveLength(1);
        expect(hb1.body.snapshot.devices[0]?.isCurrentDevice).toBe(true);
        expect(hb1.body.snapshot.quotas).toEqual({
          computers: { used: 1, limit: 3 },
          loginDevices: { used: 1, limit: 5 },
          bots: { used: 3, limit: 10 },
          remoteControlDevices: { used: 1, limit: 3 },
          imBridges: { used: 2, limit: 5 },
        });

        // Register 2 more personal computers, then 4th hits personal limit (3).
        const hb2 = yield* app.json(
          "/v1/device-fleet/heartbeat",
          jsonInit("POST", { deviceId: "mbp-14", name: "MacBook Pro" }, "oidc-alice"),
        );
        expect(hb2.status).toBe(200);
        const hb3 = yield* app.json(
          "/v1/device-fleet/heartbeat",
          jsonInit("POST", { deviceId: "linux-box", name: "Ubuntu Rig" }, "oidc-alice"),
        );
        expect(hb3.status).toBe(200);
        const hb4 = yield* app.json<{ error: string }>(
          "/v1/device-fleet/heartbeat",
          jsonInit("POST", { deviceId: "extra-box", name: "Fourth PC" }, "oidc-alice"),
        );
        expect(hb4.status).toBe(409);
        expect(hb4.body.error).toBe("quota_exceeded");

        // Another user cannot rename or remove Alice's personal device.
        const bobRename = yield* app.json<{ error: string }>(
          "/v1/device-fleet/action",
          jsonInit(
            "POST",
            { _tag: "renameDevice", deviceId: "mac-studio", name: "Hijacked" },
            "oidc-bob",
          ),
        );
        expect(bobRename.status).toBe(403);

        // Alice renames device + selects relay node + revokes session + removes a device.
        const renamed = yield* app.json<DeviceManagementSnapshot>(
          "/v1/device-fleet/action",
          jsonInit(
            "POST",
            {
              _tag: "renameDevice",
              deviceId: "mac-studio",
              name: "Studio Main",
              roleTag: "workstation",
            },
            "oidc-alice",
          ),
        );
        expect(renamed.status).toBe(200);
        expect(renamed.body.devices.find((d) => d.deviceId === "mac-studio")?.name).toBe(
          "Studio Main",
        );
        expect(renamed.body.devices.find((d) => d.deviceId === "mac-studio")?.roleTag).toBe(
          "workstation",
        );

        const switchedRelay = yield* app.json<DeviceManagementSnapshot>(
          "/v1/device-fleet/action",
          jsonInit("POST", { _tag: "selectRelayNode", relayNodeId: "relay-us" }, "oidc-alice"),
        );
        expect(switchedRelay.status).toBe(200);
        expect(switchedRelay.body.relayNode?.id).toBe("relay-us");
        expect(
          switchedRelay.body.availableRelayNodes.find((n) => n.id === "relay-us")?.assigned,
        ).toBe(true);

        const revoked = yield* app.json<DeviceManagementSnapshot>(
          "/v1/device-fleet/action",
          jsonInit(
            "POST",
            { _tag: "revokeLoginSession", sessionId: "sess-desktop-1" },
            "oidc-alice",
          ),
        );
        expect(revoked.status).toBe(200);
        expect(revoked.body.loginSessions).toHaveLength(0);

        const removed = yield* app.json<DeviceManagementSnapshot>(
          "/v1/device-fleet/action",
          jsonInit("POST", { _tag: "removeDevice", deviceId: "linux-box" }, "oidc-alice"),
        );
        expect(removed.status).toBe(200);
        expect(removed.body.devices).toHaveLength(2);
      } finally {
        yield* app.dispose();
      }
    }),
  );

  it.effect(
    "enforces enterprise RBAC, member device assignment, access policies, and org quotas",
    () =>
      Effect.gen(function* () {
        const app = makeTestHarness();
        try {
          // Alice creates an enterprise org and adds Bob as regular member.
          const createdOrg = yield* app.json<{ id: string }>(
            "/v1/openbot/orgs",
            jsonInit(
              "POST",
              { name: "Acme Robotics", edition: "enterprise", seatLimit: 50 },
              "oidc-alice",
            ),
          );
          expect(createdOrg.status).toBe(201);
          const orgId = createdOrg.body.id;

          const addBob = yield* app.json(
            `/v1/openbot/orgs/${orgId}/members`,
            jsonInit(
              "POST",
              { userSub: "user-bob", email: "bob@acme.test", role: "member" },
              "oidc-alice",
            ),
          );
          expect(addBob.status).toBe(201);

          // Alice switches to enterprise edition and registers 2 org devices.
          const entSnap = yield* app.json<DeviceManagementSnapshot>(
            "/v1/device-fleet/action",
            jsonInit("POST", { _tag: "setEdition", edition: "enterprise", orgId }, "oidc-alice"),
          );
          expect(entSnap.status).toBe(200);
          expect(entSnap.body.edition).toBe("enterprise");
          expect(entSnap.body.orgId).toBe(orgId);
          expect(entSnap.body.orgName).toBe("Acme Robotics");
          expect(entSnap.body.quotas.computers.limit).toBeNull();
          expect(entSnap.body.members).toHaveLength(2);

          yield* app.json(
            "/v1/device-fleet/heartbeat",
            jsonInit(
              "POST",
              {
                deviceId: "build-node-1",
                name: "Build Node 1",
                platform: "linux",
                orgId,
                desktopReady: true,
                cliReady: true,
                botsCount: 6,
                imBridgesCount: 3,
                sessionId: "sess-alice-ent",
                clientSurface: "web",
              },
              "oidc-alice",
            ),
          );
          yield* app.json(
            "/v1/device-fleet/heartbeat",
            jsonInit(
              "POST",
              {
                deviceId: "qa-lab-1",
                name: "QA Lab Host",
                platform: "darwin",
                orgId,
                desktopReady: true,
                cliReady: true,
              },
              "oidc-alice",
            ),
          );

          // Admin assigns Build Node 1 to Bob with cli_only policy, and QA Lab to Alice only.
          const assigned = yield* app.json<DeviceManagementSnapshot>(
            "/v1/device-fleet/action",
            jsonInit(
              "POST",
              {
                _tag: "assignDeviceMembers",
                deviceId: "build-node-1",
                memberIds: ["user-bob"],
                accessPolicy: "cli_only",
              },
              "oidc-alice",
            ),
          );
          expect(assigned.status).toBe(200);
          const buildNode = assigned.body.devices.find((d) => d.deviceId === "build-node-1");
          expect(buildNode?.assignedMemberIds).toEqual(["user-bob"]);
          expect(buildNode?.accessPolicy).toBe("cli_only");

          yield* app.json(
            "/v1/device-fleet/action",
            jsonInit(
              "POST",
              {
                _tag: "assignDeviceMembers",
                deviceId: "qa-lab-1",
                memberIds: ["user-alice"],
                accessPolicy: "full_control",
              },
              "oidc-alice",
            ),
          );

          // Assigning non-member Carol fails with 400.
          const badAssign = yield* app.json<{ error: string }>(
            "/v1/device-fleet/action",
            jsonInit(
              "POST",
              {
                _tag: "assignDeviceMembers",
                deviceId: "build-node-1",
                memberIds: ["user-carol"],
                accessPolicy: "view_only",
              },
              "oidc-alice",
            ),
          );
          expect(badAssign.status).toBe(400);
          expect(badAssign.body.error).toBe("invalid_member");

          // Regular member Bob sees only devices assigned to him (build-node-1), not qa-lab-1.
          const bobSnap = yield* app.json<DeviceManagementSnapshot>(
            `/v1/device-fleet/snapshot?orgId=${orgId}`,
            { headers: bearer("oidc-bob") },
          );
          expect(bobSnap.status).toBe(200);
          expect(bobSnap.body.devices.map((d) => d.deviceId)).toEqual(["build-node-1"]);

          // Regular member Bob cannot mutate enterprise quotas, member assignments, relay node, or remove devices.
          const bobQuota = yield* app.json(
            `/v1/device-fleet/action?orgId=${orgId}`,
            jsonInit("POST", { _tag: "setEnterpriseQuotas", computersLimit: 99 }, "oidc-bob"),
          );
          expect(bobQuota.status).toBe(403);

          const bobAssign = yield* app.json(
            `/v1/device-fleet/action?orgId=${orgId}`,
            jsonInit(
              "POST",
              {
                _tag: "assignDeviceMembers",
                deviceId: "build-node-1",
                memberIds: ["user-bob"],
                accessPolicy: "full_control",
              },
              "oidc-bob",
            ),
          );
          expect(bobAssign.status).toBe(403);

          const bobRemove = yield* app.json(
            `/v1/device-fleet/action?orgId=${orgId}`,
            jsonInit("POST", { _tag: "removeDevice", deviceId: "build-node-1" }, "oidc-bob"),
          );
          expect(bobRemove.status).toBe(403);

          // Non-member Carol is forbidden from accessing org snapshot.
          const carolSnap = yield* app.json(`/v1/device-fleet/snapshot?orgId=${orgId}`, {
            headers: bearer("oidc-carol"),
          });
          expect(carolSnap.status).toBe(403);

          // Owner Alice sets enterprise quota limits and enforces computer quota cap.
          const quotaUpdated = yield* app.json<DeviceManagementSnapshot>(
            `/v1/device-fleet/action?orgId=${orgId}`,
            jsonInit(
              "POST",
              {
                _tag: "setEnterpriseQuotas",
                computersLimit: 2,
                botsLimit: 50,
                imBridgesLimit: null,
              },
              "oidc-alice",
            ),
          );
          expect(quotaUpdated.status).toBe(200);
          expect(quotaUpdated.body.quotas.computers).toEqual({ used: 2, limit: 2 });
          expect(quotaUpdated.body.quotas.bots).toEqual({ used: 6, limit: 50 });
          expect(quotaUpdated.body.quotas.imBridges).toEqual({ used: 3, limit: null });

          // Adding a 3rd enterprise computer is blocked by the org quota (2).
          const cappedHb = yield* app.json<{ error: string }>(
            "/v1/device-fleet/heartbeat",
            jsonInit("POST", { deviceId: "overflow-node", name: "Overflow", orgId }, "oidc-alice"),
          );
          expect(cappedHb.status).toBe(409);
          expect(cappedHb.body.error).toBe("quota_exceeded");

          // Owner resets computersLimit to unlimited (null), then 3rd device succeeds.
          const unlimited = yield* app.json<DeviceManagementSnapshot>(
            `/v1/device-fleet/action?orgId=${orgId}`,
            jsonInit("POST", { _tag: "setEnterpriseQuotas", computersLimit: null }, "oidc-alice"),
          );
          expect(unlimited.status).toBe(200);
          expect(unlimited.body.quotas.computers.limit).toBeNull();

          const uncappedHb = yield* app.json(
            "/v1/device-fleet/heartbeat",
            jsonInit("POST", { deviceId: "overflow-node", name: "Overflow", orgId }, "oidc-alice"),
          );
          expect(uncappedHb.status).toBe(200);
        } finally {
          yield* app.dispose();
        }
      }),
  );
});
