import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { makeBotMcpAccess } from "./BotMcpAccess.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

const TEST_AGENTS = [
  { id: "bot-alpha", name: "Alpha", title: "Alpha Assistant", description: "Handles alpha tasks" },
  { id: "bot-beta", name: "Beta", title: "Beta Assistant", description: "Handles beta tasks" },
] as const;

describe("OpenBot MCP Access", () => {
  it.effect(
    "creates API keys with redacted snapshots, updates permissions, revokes keys, and persists state",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-" });
          let changeCount = 0;

          const mcp = yield* makeBotMcpAccess(
            baseDir,
            () => {
              changeCount += 1;
            },
            {
              listAgents: () => TEST_AGENTS,
              hostId: () => "host-local-1",
            },
          );

          const initial = mcp.snapshot();
          expect(initial.enabled).toBe(false);
          expect(initial.running).toBe(false);
          expect(initial.endpointUrl).toBeNull();
          expect(initial.grants).toHaveLength(0);
          expect(initial.agents).toEqual([
            { id: "bot-alpha", name: "Alpha" },
            { id: "bot-beta", name: "Beta" },
          ]);

          // Enable loopback Streamable HTTP MCP server
          const enabledRes = yield* mcp.action({ _tag: "setEnabled", enabled: true });
          expect(enabledRes._tag).toBe("state");
          if (enabledRes._tag === "state") {
            expect(enabledRes.state.enabled).toBe(true);
            expect(enabledRes.state.running).toBe(true);
            expect(enabledRes.state.port).not.toBeNull();
            expect(enabledRes.state.endpointUrl).toBe(
              `http://127.0.0.1:${enabledRes.state.port}/mcp`,
            );
          }

          // Create an API key grant and verify one-time secret vs redacted snapshot
          const created = yield* mcp.action({
            _tag: "createKey",
            name: "claude-desktop",
            agentIds: ["bot-alpha"],
            actions: ["tasks", "control"],
            resourceIds: ["res-1"],
            runsPerHour: 25,
            maxConcurrent: 2,
            budgetUsd: 5,
          });
          expect(created._tag).toBe("keyCreated");
          if (created._tag !== "keyCreated") return;

          const rawApiKey = created.connection?.apiKey ?? "";
          expect(rawApiKey.length).toBe(43);
          expect(created.connection?.url).toBe(created.state.endpointUrl);
          expect(created.config).toContain("openbot-claude-desktop");

          // Snapshot must NEVER expose the raw API key
          const snapAfterCreate = mcp.snapshot();
          expect(JSON.stringify(snapAfterCreate)).not.toContain(rawApiKey);
          expect(snapAfterCreate.grants).toHaveLength(1);
          const grant = snapAfterCreate.grants[0]!;
          expect(grant.name).toBe("claude-desktop");
          expect(grant.agentIds).toEqual(["bot-alpha"]);
          expect(grant.actions).toEqual(["tasks", "control"]);
          expect(grant.resourceIds).toEqual(["res-1"]);
          expect(grant.runsPerHour).toBe(25);
          expect(grant.maxConcurrent).toBe(2);
          expect(grant.budgetUsd).toBe(5);
          expect(grant.keyPreview).toBe(`${rawApiKey.slice(0, 4)}…${rawApiKey.slice(-4)}`);
          expect(snapAfterCreate.usage.totalGrants).toBe(1);

          // Update permissions without rotating the API key
          const updated = yield* mcp.action({
            _tag: "updateKey",
            name: "claude-desktop",
            agentIds: ["bot-alpha", "bot-beta"],
            actions: ["tasks", "files", "memory"],
            resourceIds: ["res-1", "res-2"],
            runsPerHour: 60,
            maxConcurrent: null,
            budgetUsd: 12.5,
          });
          expect(updated._tag).toBe("state");
          if (updated._tag === "state") {
            const nextGrant = updated.state.grants[0]!;
            expect(nextGrant.agentIds).toEqual(["bot-alpha", "bot-beta"]);
            expect(nextGrant.actions).toEqual(["tasks", "files", "memory"]);
            expect(nextGrant.resourceIds).toEqual(["res-1", "res-2"]);
            expect(nextGrant.runsPerHour).toBe(60);
            expect(nextGrant.maxConcurrent).toBeUndefined();
            expect(nextGrant.budgetUsd).toBe(12.5);
            expect(nextGrant.keyPreview).toBe(`${rawApiKey.slice(0, 4)}…${rawApiKey.slice(-4)}`);
          }

          // Reject invalid agent ID on updateKey
          const badAgent = yield* mcp
            .action({
              _tag: "updateKey",
              name: "claude-desktop",
              agentIds: ["nonexistent-bot"],
            })
            .pipe(Effect.exit);
          expect(badAgent._tag).toBe("Failure");

          // Disable before reloading to avoid competing on the same port in the same scope
          yield* mcp.action({ _tag: "setEnabled", enabled: false });
          expect(mcp.snapshot().running).toBe(false);
          expect(mcp.snapshot().endpointUrl).toBeNull();

          // Reload from disk and verify updated permissions survived restart
          const reloaded = yield* makeBotMcpAccess(baseDir, () => {}, {
            listAgents: () => TEST_AGENTS,
            hostId: () => "host-local-1",
          });
          const reloadedSnap = reloaded.snapshot();
          expect(reloadedSnap.grants).toHaveLength(1);
          expect(reloadedSnap.grants[0]?.agentIds).toEqual(["bot-alpha", "bot-beta"]);
          expect(reloadedSnap.grants[0]?.actions).toEqual(["tasks", "files", "memory"]);
          expect(reloadedSnap.grants[0]?.runsPerHour).toBe(60);
          expect(reloadedSnap.grants[0]?.budgetUsd).toBe(12.5);

          // Revoke key and confirm removal + not-found on repeat revoke
          const revoked = yield* reloaded.action({ _tag: "revokeKey", name: "claude-desktop" });
          expect(revoked._tag).toBe("state");
          if (revoked._tag === "state") {
            expect(revoked.state.grants).toHaveLength(0);
            expect(revoked.state.usage.totalGrants).toBe(0);
          }

          const revokeAgain = yield* reloaded
            .action({ _tag: "revokeKey", name: "claude-desktop" })
            .pipe(Effect.exit);
          expect(revokeAgain._tag).toBe("Failure");
          expect(changeCount).toBeGreaterThan(0);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "toggles server links on/off, removes server links, and creates/redeems remote invites",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-links-" });

          const mcp = yield* makeBotMcpAccess(baseDir, () => {}, {
            listAgents: () => TEST_AGENTS,
            hostId: () => "host-alpha",
            redeemInvite: (invite, name) =>
              Effect.succeed({
                config: {
                  id: "",
                  name,
                  transport: "http" as const,
                  enabled: false,
                  command: "",
                  args: [],
                  env: [],
                  envPassthrough: [],
                  workingDirectory: "",
                  url: `${new URL(invite).origin}/mcp`,
                  headers: [{ key: "Authorization", value: "Bearer redeemed-token" }],
                },
              }),
          });

          // Enable with HTTPS publicOrigin so remote invites are allowed
          yield* mcp.action({
            _tag: "setEnabled",
            enabled: true,
            publicOrigin: "https://bots.example.com",
          });
          expect(mcp.snapshot().publicOrigin).toBe("https://bots.example.com");

          // Create local grant then mint a remote invite for it
          yield* mcp.action({
            _tag: "createKey",
            name: "remote-peer",
            agentIds: ["bot-alpha"],
            actions: ["tasks"],
          });
          const inviteRes = yield* mcp.action({ _tag: "createInvite", name: "remote-peer" });
          expect(inviteRes._tag).toBe("inviteCreated");
          if (inviteRes._tag === "inviteCreated") {
            expect(inviteRes.invite.startsWith("https://bots.example.com/mcp/invite#")).toBe(true);

            // Redeem invite and verify saved peer server
            const redeemed = yield* mcp.action({
              _tag: "redeemInvite",
              invite: inviteRes.invite,
              name: "remote-office",
            });
            expect(redeemed._tag).toBe("inviteRedeemed");
            if (redeemed._tag === "inviteRedeemed") {
              expect(redeemed.serverName).toBe("remote-office");
              expect(redeemed.serverUrl).toBe("https://bots.example.com/mcp");
            }
            expect(mcp.peerServers().some((peer) => peer.name === "remote-office")).toBe(true);
          }

          // Toggle a Server Link ON
          const linkOn = yield* mcp.action({
            _tag: "toggleServerLink",
            peerHostId: "host-beta",
            peerName: "Beta Office",
            enabled: true,
          });
          expect(linkOn._tag).toBe("state");
          if (linkOn._tag === "state") {
            expect(linkOn.state.links).toHaveLength(1);
            expect(linkOn.state.links[0]?.hostId).toBe("host-beta");
            expect(linkOn.state.links[0]?.name).toBe("Beta Office");
            expect(linkOn.state.links[0]?.enabled).toBe(true);
            expect(linkOn.state.usage.linkedServers).toBe(1);
          }
          expect(yield* mcp.linkAllowed("host-beta")).toBe(true);

          // Toggle the Server Link OFF (keeps metadata, disables live link grant)
          const linkOff = yield* mcp.action({
            _tag: "toggleServerLink",
            peerHostId: "host-beta",
            enabled: false,
          });
          expect(linkOff._tag).toBe("state");
          if (linkOff._tag === "state") {
            expect(linkOff.state.links).toHaveLength(1);
            expect(linkOff.state.links[0]?.hostId).toBe("host-beta");
            expect(linkOff.state.links[0]?.name).toBe("Beta Office");
            expect(linkOff.state.links[0]?.enabled).toBe(false);
            expect(linkOff.state.usage.linkedServers).toBe(0);
          }
          expect(yield* mcp.linkAllowed("host-beta")).toBe(false);

          // Remove the Server Link completely
          const removed = yield* mcp.action({
            _tag: "removeServerLink",
            peerHostId: "host-beta",
          });
          expect(removed._tag).toBe("state");
          if (removed._tag === "state") {
            expect(removed.state.links).toHaveLength(0);
            expect(removed.state.usage.linkedServers).toBe(0);
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
