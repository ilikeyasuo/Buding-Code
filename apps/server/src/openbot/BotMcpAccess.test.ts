import * as NodeEvents from "node:events";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Type-only Node HTTP request/response types for testing handleIncomingLinkRequest.
import type * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  createOpenBotMcpActionsHost,
  handleIncomingLinkRequest,
  makeBotMcpAccess,
  OPENBOT_MCP_LINK_ROUTE,
} from "./BotMcpAccess.ts";

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  SecureRandom.layerWebCrypto,
  FetchHttpClient.layer,
);

const createMockNodeHttpExchange = (input: {
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}) => {
  const req = Object.assign(new NodeEvents.EventEmitter(), {
    method: input.method,
    headers: { ...input.headers },
  });
  let statusCode = 0;
  const responseHeaders: Record<string, string> = {};
  let responseBody = "";
  const res = {
    setHeader(name: string, value: string) {
      responseHeaders[name.toLowerCase()] = value;
      return res;
    },
    writeHead(status: number, headers?: Readonly<Record<string, string>>) {
      statusCode = status;
      if (headers) {
        for (const [key, value] of Object.entries(headers)) {
          responseHeaders[key.toLowerCase()] = value;
        }
      }
      return res;
    },
    end(chunk?: string) {
      if (typeof chunk === "string") responseBody += chunk;
      return res;
    },
  };
  queueMicrotask(() => {
    if (input.body !== undefined) {
      req.emit("data", Buffer.from(input.body, "utf8"));
    }
    req.emit("end");
  });
  return {
    req: req as unknown as NodeHttp.IncomingMessage,
    res: res as unknown as NodeHttp.ServerResponse,
    result: () => ({ statusCode, headers: responseHeaders, body: responseBody }),
  };
};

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
                  url: `${new URL(invite).origin}${new URL(invite).pathname.replace(/\/invite$/u, "/mcp")}`,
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
          expect(mcp.snapshot().endpointUrl).toBe("https://bots.example.com/openbot-mcp/mcp");
          expect(mcp.snapshot().publicEndpointUrl).toBe("https://bots.example.com/openbot-mcp/mcp");

          // Per-third-party-MCP-server RBAC (CT-11)
          const initialRbac = yield* mcp.action({ _tag: "getServerAccess" });
          expect(initialRbac._tag).toBe("serverAccess");
          if (initialRbac._tag === "serverAccess") {
            expect(initialRbac.serverAccess.revision).toBe(0);
          }
          const updatedRbac = yield* mcp.action({
            _tag: "setServerAccess",
            mcpServerId: "linear",
            revision: 0,
            access: {
              agents: ["bot-alpha"],
              everyone: "none",
              roles: { eng: "use", admins: "manage" },
            },
          });
          expect(updatedRbac._tag).toBe("serverAccess");
          if (updatedRbac._tag === "serverAccess") {
            expect(updatedRbac.serverAccess.revision).toBe(1);
            expect(updatedRbac.serverAccess.servers?.linear).toEqual({
              agents: ["bot-alpha"],
              everyone: "none",
              roles: { eng: "use", admins: "manage" },
            });
          }
          expect(mcp.canAgentUseServer("linear", "bot-alpha")).toBe(true);
          expect(mcp.canAgentUseServer("linear", "bot-beta")).toBe(false);
          expect(
            mcp.serverAccessLevelForMember("linear", {
              id: "m1",
              admin: false,
              roleIds: ["eng"],
            }),
          ).toBe("use");
          expect(
            mcp.serverAccessLevelForMember("linear", {
              id: "m2",
              admin: false,
              roleIds: [],
            }),
          ).toBe("none");
          const staleRbac = yield* mcp
            .action({
              _tag: "setServerAccess",
              mcpServerId: "linear",
              revision: 0,
              access: { agents: null, everyone: "use", roles: {} },
            })
            .pipe(Effect.result);
          expect(staleRbac._tag).toBe("Failure");

          // Non-admin member snapshot omits admin `servers` map and scopes `mine`
          const memberRbac = yield* mcp.action(
            { _tag: "getServerAccess" },
            { member: { id: "m1", admin: false, roleIds: ["eng"] } },
          );
          expect(memberRbac._tag).toBe("serverAccess");
          if (memberRbac._tag === "serverAccess") {
            expect(memberRbac.serverAccess.servers).toBeUndefined();
            expect(memberRbac.serverAccess.mine).toEqual({ linear: "use" });
            expect(memberRbac.state.serverAccess?.servers).toBeUndefined();
          }

          // Upstream bounds: >1000 agents or >100 roles are refused
          const tooManyAgents = yield* mcp
            .action({
              _tag: "setServerAccess",
              mcpServerId: "linear",
              revision: 1,
              access: {
                agents: Array.from({ length: 1001 }, (_, i) => `bot-${i}`),
                everyone: "use",
                roles: {},
              },
            })
            .pipe(Effect.result);
          expect(tooManyAgents._tag).toBe("Failure");

          const tooManyRoles = yield* mcp
            .action({
              _tag: "setServerAccess",
              mcpServerId: "linear",
              revision: 1,
              access: {
                agents: null,
                everyone: "use",
                roles: Object.fromEntries(
                  Array.from({ length: 101 }, (_, i) => [`role-${i}`, "use" as const]),
                ),
              },
            })
            .pipe(Effect.result);
          expect(tooManyRoles._tag).toBe("Failure");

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
            expect(
              inviteRes.invite.startsWith("https://bots.example.com/openbot-mcp/invite#"),
            ).toBe(true);

            // Redeem invite and verify saved peer server
            const redeemed = yield* mcp.action({
              _tag: "redeemInvite",
              invite: inviteRes.invite,
              name: "remote-office",
            });
            expect(redeemed._tag).toBe("inviteRedeemed");
            if (redeemed._tag === "inviteRedeemed") {
              expect(redeemed.serverName).toBe("remote-office");
              expect(redeemed.serverUrl).toBe("https://bots.example.com/openbot-mcp/mcp");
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

  it.live(
    "binds runtime hooks, registers real action tools via createOpenBotMcpActionsHost, and restarts the HTTP server",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-runtime-" });

          const mcp = yield* makeBotMcpAccess(baseDir, () => {}, {
            listAgents: () => TEST_AGENTS,
            hostId: () => "host-runtime-1",
          });

          // Enable server before binding runtime hooks
          yield* mcp.action({ _tag: "setEnabled", enabled: true });
          const created = yield* mcp.action({
            _tag: "createKey",
            name: "actions-client",
            agentIds: ["bot-alpha"],
            actions: ["tasks", "memory", "admin", "tables", "dashboard"],
            resourceIds: ["card-1", "metrics"],
          });
          expect(created._tag).toBe("keyCreated");
          if (created._tag !== "keyCreated" || !created.connection) return;
          const { url, apiKey } = created.connection;

          const httpClient = yield* HttpClient.HttpClient;
          const callMcp = (payload: Record<string, unknown>) =>
            Effect.gen(function* () {
              const req = HttpClientRequest.post(url).pipe(
                HttpClientRequest.setHeader("content-type", "application/json"),
                HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
                HttpClientRequest.setHeader("authorization", `Bearer ${apiKey}`),
                HttpClientRequest.bodyJsonUnsafe(payload),
              );
              const res = yield* httpClient.execute(req);
              const json = (yield* res.json) as Record<string, unknown>;
              return { status: res.status, json };
            });

          // Before bindRuntime, only base tasks tools are registered (no memory/admin action tools)
          const beforeTools = yield* callMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
          expect(beforeTools.status).toBe(200);
          const beforeResult = beforeTools.json.result as { tools: { name: string }[] };
          expect(beforeResult.tools.some((t) => t.name === "list_agents")).toBe(true);
          expect(beforeResult.tools.some((t) => t.name === "list_memories")).toBe(false);

          // Bind runtime with real actions host + custom server list/save callbacks
          const memories = [
            {
              id: "mem-1",
              agentId: "bot-alpha",
              text: "Prefers concise summaries",
              origin: "manual" as const,
              sourceTurnId: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ];
          const savedPeers: string[] = [];

          yield* mcp.bindRuntime({
            turnAnswer: (_agentId, turnId) => `answer:${turnId}`,
            savePeer: (input) =>
              Effect.sync(() => {
                savedPeers.push(input.config.name);
                return { ...input.config, id: "custom-peer-1" };
              }),
            removeServer: () => Effect.void,
            listServers: () => [],
            actions: () =>
              createOpenBotMcpActionsHost({
                agents: {
                  listAgents: () => [
                    {
                      id: "bot-alpha",
                      name: "Alpha",
                      title: "Alpha Assistant",
                      description: "Handles alpha tasks",
                      notifications: false,
                      provider: "codex",
                      model: "gpt-5",
                      reasoningEffort: "medium",
                      access: "workspace",
                      additionalFolders: [],
                      computerUse: false,
                      threadId: null,
                      workspacePath: "",
                      preview: "",
                      updatedAt: null,
                      avatarSeed: "bot-alpha",
                      avatarHue: null,
                      avatarUrl: null,
                    },
                  ],
                },
                memory: {
                  listMemories: (agentId) => memories.filter((m) => m.agentId === agentId),
                  createMemory: ({ agentId, text }) => {
                    const entry = {
                      id: `mem-${memories.length + 1}`,
                      agentId,
                      text,
                      origin: "manual" as const,
                      sourceTurnId: null,
                      createdAt: "2026-01-02T00:00:00.000Z",
                      updatedAt: "2026-01-02T00:00:00.000Z",
                    };
                    memories.push(entry);
                    return entry;
                  },
                },
                tables: {
                  listTables: () =>
                    Effect.succeed([
                      { name: "metrics", ownerAgentId: "bot-alpha", rowCount: 2, sql: "" },
                    ]),
                  query: () =>
                    Effect.succeed({
                      ok: true as const,
                      value: {
                        columns: ["id", "score"],
                        rows: [
                          ["r1", 42],
                          ["r2", 99],
                        ],
                        truncated: false,
                      },
                    }),
                },
                admin: {
                  releaseSnapshot: () => ({
                    currentVersion: "1.2.3",
                    latestVersion: "1.2.4",
                    phase: "available",
                    method: "self-update",
                  }),
                },
              }),
          });

          // After bindRuntime, the restarted live server immediately exposes & runs bound action tools
          const afterTools = yield* callMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
          expect(afterTools.status).toBe(200);
          const afterResult = afterTools.json.result as { tools: { name: string }[] };
          const toolNames = afterResult.tools.map((t) => t.name);
          expect(toolNames).toContain("list_memories");
          expect(toolNames).toContain("create_memory");
          expect(toolNames).toContain("list_tables");
          expect(toolNames).toContain("read_table");
          expect(toolNames).toContain("get_server_version");

          // Execute list_memories through the live HTTP server
          const memCall = yield* callMcp({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "list_memories", arguments: { agentId: "bot-alpha" } },
          });
          expect(memCall.status).toBe(200);
          const memResult = memCall.json.result as {
            isError?: boolean;
            structuredContent?: { memories: { id: string; text: string }[] };
          };
          expect(memResult.isError).toBeFalsy();
          expect(memResult.structuredContent?.memories).toEqual([
            { id: "mem-1", text: "Prefers concise summaries", origin: "manual" },
          ]);

          // Execute read_table through the live HTTP server
          const tableCall = yield* callMcp({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: { name: "read_table", arguments: { name: "metrics", limit: 10, offset: 0 } },
          });
          expect(tableCall.status).toBe(200);
          const tableResult = tableCall.json.result as {
            isError?: boolean;
            structuredContent?: { rows: Record<string, unknown>[] };
          };
          expect(tableResult.isError).toBeFalsy();
          expect(tableResult.structuredContent?.rows).toEqual([
            { id: "r1", score: 42 },
            { id: "r2", score: 99 },
          ]);

          // Execute get_server_version through the live HTTP server
          const verCall = yield* callMcp({
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: { name: "get_server_version", arguments: {} },
          });
          expect(verCall.status).toBe(200);
          const verResult = verCall.json.result as {
            structuredContent?: { release: { currentVersion: string } };
          };
          expect(verResult.structuredContent?.release.currentVersion).toBe("1.2.3");
          expect(savedPeers).toEqual([]);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "forwards outbound HTTPS link requests and serves incoming link requests via handleIncomingLinkRequest",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dirA = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-link-a-" });
          const dirB = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-link-b-" });

          const serverB = yield* makeBotMcpAccess(dirB, () => {}, {
            listAgents: () => TEST_AGENTS,
            hostId: () => "host-beta",
          });
          yield* serverB.action({ _tag: "setEnabled", enabled: true });
          yield* serverB.action({
            _tag: "toggleServerLink",
            peerHostId: "host-alpha",
            peerName: "Alpha Office",
            enabled: true,
          });

          // Fail-closed: without verifyLinkRequest (or authenticated: true), even a linked host is rejected with 401
          const unverifiedExchange = createMockNodeHttpExchange({
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openbot-host-id": "host-alpha",
            },
            body: JSON.stringify({
              body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }),
            }),
          });
          yield* handleIncomingLinkRequest(serverB, unverifiedExchange.req, unverifiedExchange.res);
          expect(unverifiedExchange.result().statusCode).toBe(401);

          // Bind a link verifier on Server B requiring a shared link proof header
          yield* serverB.bindRuntime({
            verifyLinkRequest: (_peerHostId, headers) =>
              Effect.succeed(headers["x-link-proof"] === "valid-peer-proof"),
          });

          // Mount Server B's link endpoint through Effect HttpRouter (matching webhookRoute.ts)
          const routeLayer = HttpRouter.add("POST", OPENBOT_MCP_LINK_ROUTE, (request) =>
            Effect.gen(function* () {
              const rawBody = yield* request.text;
              const outcome = yield* serverB.receiveLinkRequest(request.headers, rawBody);
              if (outcome.body === null) {
                return HttpServerResponse.empty({ status: outcome.status });
              }
              return HttpServerResponse.jsonUnsafe(outcome.body, { status: outcome.status });
            }),
          );
          const { handler, dispose } = HttpRouter.toWebHandler(routeLayer, {
            disableLogger: true,
          });
          yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));

          // Route HTTPS fetch for https://beta.example.com directly into Server B's handler
          const observedUrls: string[] = [];
          const observedHostHeaders: string[] = [];
          const routedFetch: typeof fetch = (input, init) => {
            const rawUrl =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            observedUrls.push(rawUrl);
            const headers = new Headers(init?.headers);
            observedHostHeaders.push(headers.get("x-openbot-host-id") ?? "");
            return handler(new Request(rawUrl, init));
          };

          const serverA = yield* makeBotMcpAccess(dirA, () => {}, {
            listAgents: () => TEST_AGENTS,
            hostId: () => "host-alpha",
            peerOrigins: { "host-beta": "https://beta.example.com" },
            peerLinkHeaders: () => ({ "x-link-proof": "valid-peer-proof" }),
            linkFetch: routedFetch,
          });

          // Successful server-to-server MCP link call
          const linkRes = yield* serverA.linkRequest(
            "host-beta",
            JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          );
          expect(observedUrls).toEqual([`https://beta.example.com${OPENBOT_MCP_LINK_ROUTE}`]);
          expect(observedHostHeaders).toEqual(["host-alpha"]);
          expect(linkRes.status).toBe(200);
          const parsedBody = JSON.parse(linkRes.body) as {
            result?: { tools?: { name: string }[] };
          };
          expect(parsedBody.result?.tools?.some((t) => t.name === "list_agents")).toBe(true);

          // Unknown peer origin returns 503 cleanly
          const unknownPeer = yield* serverA.linkRequest(
            "host-unknown",
            JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
          );
          expect(unknownPeer).toEqual({ status: 503, body: "" });

          // Direct Node HTTP handler: linked peer succeeds with 200 when verified
          const linkedNodeExchange = createMockNodeHttpExchange({
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openbot-host-id": "host-alpha",
              "x-link-proof": "valid-peer-proof",
            },
            body: JSON.stringify({
              body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
            }),
          });
          yield* handleIncomingLinkRequest(serverB, linkedNodeExchange.req, linkedNodeExchange.res);
          expect(linkedNodeExchange.result().statusCode).toBe(200);
          expect(linkedNodeExchange.result().body).toContain("list_agents");

          // Direct Node HTTP handler: wrong link proof header is rejected with 401
          const badProofExchange = createMockNodeHttpExchange({
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openbot-host-id": "host-alpha",
              "x-link-proof": "forged-proof",
            },
            body: JSON.stringify({
              body: JSON.stringify({ jsonrpc: "2.0", id: 30, method: "tools/list" }),
            }),
          });
          yield* handleIncomingLinkRequest(serverB, badProofExchange.req, badProofExchange.res);
          expect(badProofExchange.result().statusCode).toBe(401);

          // Direct Node HTTP handler: unlinked peer host is rejected with 403
          const unlinkedExchange = createMockNodeHttpExchange({
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openbot-host-id": "host-unlinked",
              "x-link-proof": "valid-peer-proof",
            },
            body: JSON.stringify({
              body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
            }),
          });
          yield* handleIncomingLinkRequest(serverB, unlinkedExchange.req, unlinkedExchange.res);
          expect(unlinkedExchange.result().statusCode).toBe(403);

          // Direct Node HTTP handler: non-POST method is rejected with 405
          const getExchange = createMockNodeHttpExchange({ method: "GET" });
          yield* handleIncomingLinkRequest(serverB, getExchange.req, getExchange.res);
          expect(getExchange.result().statusCode).toBe(405);

          // Timeout returns 504 cleanly
          yield* serverA.bindRuntime({
            linkRequestTimeoutMs: 25,
            linkFetch: (_input, init) =>
              new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => {
                  const err = new Error("Timed out");
                  err.name = "TimeoutError";
                  reject(err);
                });
              }),
          });
          const timeoutRes = yield* serverA.linkRequest(
            "host-beta",
            JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" }),
          );
          expect(timeoutRes).toEqual({ status: 504, body: "" });
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "proxies HTTP requests to the running loopback OpenBot MCP server and returns 503 when stopped",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-proxy-" });
          const mcp = yield* makeBotMcpAccess(baseDir, () => {}, {
            listAgents: () => TEST_AGENTS,
          });

          const stopped = yield* mcp.proxyHttpRequest({
            method: "GET",
            targetPath: "/.well-known/oauth-protected-resource/mcp",
            headers: {},
            body: null,
          });
          expect(stopped.status).toBe(503);

          yield* mcp.action({
            _tag: "setEnabled",
            enabled: true,
            publicOrigin: "https://bots.example.com",
          });
          expect(mcp.loopbackBaseUrl()).not.toBeNull();

          const created = yield* mcp.action({
            _tag: "createKey",
            name: "proxy-client",
            agentIds: ["bot-alpha"],
            actions: ["tasks"],
          });
          expect(created._tag).toBe("keyCreated");
          if (created._tag !== "keyCreated") return;
          const apiKey = created.connection?.apiKey ?? "";
          expect(apiKey.length).toBeGreaterThan(20);

          const unauth = yield* mcp.proxyHttpRequest({
            method: "POST",
            targetPath: "/mcp",
            headers: { "content-type": "application/json" },
            body: new TextEncoder().encode("{}"),
          });
          expect(unauth.status).toBe(401);

          const init = yield* mcp.proxyHttpRequest({
            method: "POST",
            targetPath: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${apiKey}`,
            },
            body: new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-03-26",
                  capabilities: {},
                  clientInfo: { name: "proxy-test", version: "1.0.0" },
                },
              }),
            ),
          });
          expect(init.status).toBe(200);
          expect(Buffer.from(init.body).toString("utf8")).toContain("protocolVersion");

          const meta = yield* mcp.proxyHttpRequest({
            method: "GET",
            targetPath: "/.well-known/oauth-protected-resource/mcp",
            headers: { accept: "application/json", host: "bots.example.com" },
            body: null,
          });
          expect(meta.status).toBe(200);
          const resourceMeta = JSON.parse(Buffer.from(meta.body).toString("utf8")) as {
            resource: string;
            authorization_servers: string[];
          };
          expect(resourceMeta.resource).toBe("https://bots.example.com/openbot-mcp/mcp");
          expect(resourceMeta.authorization_servers).toEqual([
            "https://bots.example.com/openbot-mcp",
          ]);

          const authMeta = yield* mcp.proxyHttpRequest({
            method: "GET",
            targetPath: "/.well-known/oauth-authorization-server",
            headers: { accept: "application/json", host: "bots.example.com" },
            body: null,
          });
          expect(authMeta.status).toBe(200);
          const oauthMeta = JSON.parse(Buffer.from(authMeta.body).toString("utf8")) as {
            issuer: string;
            authorization_endpoint: string;
            token_endpoint: string;
          };
          expect(oauthMeta.issuer).toBe("https://bots.example.com/openbot-mcp");
          expect(oauthMeta.authorization_endpoint).toBe(
            "https://bots.example.com/openbot-mcp/oauth/authorize",
          );
          expect(oauthMeta.token_endpoint).toBe("https://bots.example.com/openbot-mcp/oauth/token");

          // proxyHttpRequestStream streams text/event-stream responses live without buffering.
          const initStream = yield* mcp.proxyHttpRequestStream({
            method: "POST",
            targetPath: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${apiKey}`,
            },
            body: new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "initialize",
                params: {
                  protocolVersion: "2025-03-26",
                  capabilities: {},
                  clientInfo: { name: "proxy-stream-test", version: "1.0.0" },
                },
              }),
            ),
          });
          expect(initStream.status).toBe(200);
          if (initStream.kind === "stream") {
            expect(initStream.headers["cache-control"]).toContain("no-transform");
            const firstChunk = yield* Stream.runHead(initStream.stream);
            expect(firstChunk._tag).toBe("Some");
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "exposes real package version and typed refusal instead of Effect.die for unconfigured admin update",
    () =>
      Effect.gen(function* () {
        const host = createOpenBotMcpActionsHost();
        const updateSnap = host.update().snapshot();
        const releaseSnap = host.release.snapshot();
        expect(updateSnap.currentVersion).not.toBe("0.0.0");
        expect(releaseSnap.currentVersion).toBe(updateSnap.currentVersion);

        const outcome = yield* (
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendor RequestedUpdate.requestWhenIdle returns Effect<HostUpdateStatus, unknown>.
          host
            .update()
            .requestWhenIdle({ id: "member-1", name: "Alice" })
            .pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
            )
        );
        expect(outcome.ok).toBe(false);
        if (!outcome.ok) {
          expect(outcome.error).toMatchObject({
            _tag: "OpenBotChannelError",
            reason: "refused",
          });
        }

        // Unconfigured dashboard.forAgents().removeAgent fails explicitly (never a silent no-op).
        const removeExit = yield* host.dashboard
          .forAgents()
          .removeAgent("bot-alpha")
          .pipe(Effect.exit);
        expect(removeExit._tag).toBe("Failure");
      }),
  );

  it.effect("propagates real caller role into admin.updateMember instead of hardcoding owner", () =>
    Effect.gen(function* () {
      const seenRoles: Array<{ readonly actorId: string; readonly role: string }> = [];
      const baseMember = {
        id: "member-target",
        username: "target@example.com",
        email: "target@example.com",
        name: "Target",
        role: "member" as const,
        createdAt: "2026-01-01T00:00:00.000Z",
        disabled: false,
      };
      const host = createOpenBotMcpActionsHost({
        admin: {
          listMembers: () =>
            Effect.succeed([
              { ...baseMember, id: "member-admin", name: "Admin", role: "admin" as const },
              {
                ...baseMember,
                id: "member-disabled",
                name: "Disabled",
                role: "admin" as const,
                disabled: true,
              },
              baseMember,
            ]),
          updateMember: (input, actor) =>
            Effect.sync(() => {
              seenRoles.push({ actorId: actor.id, role: actor.role });
              return {
                ...baseMember,
                id: input.memberId,
                role: input.role === "admin" ? ("admin" as const) : ("member" as const),
              };
            }),
        },
      });

      const runUpdate = (
        targetHost: ReturnType<typeof createOpenBotMcpActionsHost>,
        input: Parameters<
          ReturnType<typeof createOpenBotMcpActionsHost>["team"]["updateMember"]
        >[0],
        actor: Parameters<
          ReturnType<typeof createOpenBotMcpActionsHost>["team"]["updateMember"]
        >[1],
      ) =>
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Vendor HostService.updateMember returns Effect<TeamMemberSummary, unknown>.
        targetHost.team.updateMember(input, actor).pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        );

      // Known org admin gets their real "admin" role.
      const adminRes = yield* runUpdate(
        host,
        { memberId: "member-target", role: "admin" },
        { id: "member-admin", name: "Admin" },
      );
      expect(adminRes.ok).toBe(true);
      // Unknown actor defaults to least-privilege "member", never "owner".
      const unknownRes = yield* runUpdate(
        host,
        { memberId: "member-target", role: "member" },
        { id: "mcp:unknown", name: "MCP Client" },
      );
      expect(unknownRes.ok).toBe(true);
      expect(seenRoles).toEqual([
        { actorId: "member-admin", role: "admin" },
        { actorId: "mcp:unknown", role: "member" },
      ]);

      // Disabled org member is refused.
      const disabledRes = yield* runUpdate(
        host,
        { memberId: "member-target", role: "admin" },
        { id: "member-disabled", name: "Disabled" },
      );
      expect(disabledRes.ok).toBe(false);

      // Custom resolveActorRole overrides lookup cleanly.
      const customSeen: string[] = [];
      const customHost = createOpenBotMcpActionsHost({
        admin: {
          resolveActorRole: (actor) => (actor?.id.startsWith("mcp:") ? "admin" : "member"),
          updateMember: (input, actor) =>
            Effect.sync(() => {
              customSeen.push(actor.role);
              return {
                ...baseMember,
                id: input.memberId,
                role: input.role === "admin" ? ("admin" as const) : ("member" as const),
              };
            }),
        },
      });
      const customRes = yield* runUpdate(
        customHost,
        { memberId: "member-target", role: "admin" },
        { id: "mcp:grant-hash", name: "Admin Grant" },
      );
      expect(customRes.ok).toBe(true);
      expect(customSeen).toEqual(["admin"]);
    }),
  );

  it.effect(
    "unifies live McpAccess so updateKey takes effect immediately with 0o600 permissions, preserves grant url/config, and honors X-Forwarded-Host",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-mcp-parity-" });
          const mcp = yield* makeBotMcpAccess(baseDir, () => {}, {
            listAgents: () => TEST_AGENTS,
          });

          yield* mcp.action({
            _tag: "setEnabled",
            enabled: true,
            publicOrigin: "https://bots.example.com",
          });

          const created = yield* mcp.action({
            _tag: "createKey",
            name: "live-client",
            agentIds: ["bot-alpha"],
            actions: ["tasks"],
          });
          expect(created._tag).toBe("keyCreated");
          if (created._tag !== "keyCreated") return;
          const apiKey = created.connection?.apiKey ?? "";

          // Grant snapshot preserves url and config fields.
          const listedGrant = mcp.snapshot().grants.find((g) => g.name === "live-client");
          expect(listedGrant?.url).toBe(`http://127.0.0.1:${mcp.snapshot().port}/mcp`);
          expect(listedGrant?.config).toContain("openbot-live-client");

          // Update key to remove "files" / add "memory" and change agentIds -> writes with 0o600 and updates live server immediately.
          yield* mcp.action({
            _tag: "updateKey",
            name: "live-client",
            agentIds: ["bot-beta"],
            actions: ["tasks", "memory"],
          });

          const grantFiles = yield* fs.readDirectory(path.join(baseDir, "openbot-mcp", "grants"));
          expect(grantFiles.length).toBeGreaterThan(0);
          const grantStat = yield* fs.stat(
            path.join(baseDir, "openbot-mcp", "grants", grantFiles[0]!),
          );
          expect(grantStat.mode & 0o777).toBe(0o600);

          // X-Forwarded-Host matching publicOrigin marks the request as remote:
          // a local-only key is rejected (401) rather than bypassed via loopback Host header.
          const remoteRejected = yield* mcp.proxyHttpRequest({
            method: "POST",
            targetPath: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${apiKey}`,
              host: "127.0.0.1:3773",
              "x-forwarded-host": "bots.example.com",
              "x-forwarded-proto": "https",
            },
            body: new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-03-26",
                  capabilities: {},
                  clientInfo: { name: "parity-client", version: "1.0.0" },
                },
              }),
            ),
          });
          expect(remoteRejected.status).toBe(401);

          // Live MCP server immediately reflects updated key permissions on loopback without restart:
          // call list_agents and verify only updated agentIds ("bot-beta", not "bot-alpha") are visible.
          const listRes = yield* mcp.proxyHttpRequest({
            method: "POST",
            targetPath: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${apiKey}`,
            },
            body: new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "list_agents", arguments: {} },
              }),
            ),
          });
          expect(listRes.status).toBe(200);
          const listBody = Buffer.from(listRes.body).toString("utf8");
          expect(listBody).toContain("bot-beta");
          expect(listBody).not.toContain("bot-alpha");

          // Remote key succeeds via X-Forwarded-Host: bots.example.com.
          const remoteCreated = yield* mcp.action({
            _tag: "createKey",
            name: "remote-client",
            agentIds: ["bot-alpha"],
            actions: ["tasks"],
            remoteKey: true,
          });
          expect(remoteCreated._tag).toBe("keyCreated");
          if (remoteCreated._tag !== "keyCreated") return;
          const remoteInit = yield* mcp.proxyHttpRequest({
            method: "POST",
            targetPath: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${remoteCreated.connection?.apiKey ?? ""}`,
              host: "127.0.0.1:3773",
              "x-forwarded-host": "bots.example.com",
              "x-forwarded-proto": "https",
            },
            body: new TextEncoder().encode(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "initialize",
                params: {
                  protocolVersion: "2025-03-26",
                  capabilities: {},
                  clientInfo: { name: "remote-parity", version: "1.0.0" },
                },
              }),
            ),
          });
          expect(remoteInit.status).toBe(200);
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
