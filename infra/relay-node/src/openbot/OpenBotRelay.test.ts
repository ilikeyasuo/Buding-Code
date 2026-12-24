import { describe, expect, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Zip from "effect/encoding/Zip";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as RelayIdentityVerifier from "t3code-relay/src/auth/RelayIdentityVerifier.ts";
import * as ManagedEndpointAllocations from "t3code-relay/src/environments/ManagedEndpointAllocations.ts";

import type { FrpTunnelRow } from "../frp/FrpTunnels.ts";
import { OpenBotOtpDelivery, type OpenBotOtpMessage } from "./OpenBotAuth.ts";
import { normalizeSiteAssetPath } from "./OpenBotHostedSites.ts";
import { encodeJson } from "./OpenBotJson.ts";
import * as OpenBotRoutes from "./OpenBotRoutes.ts";
import * as OpenBotStore from "./OpenBotStore.ts";
import {
  OpenBotEnvironmentEndpointResolver,
  resolveManagedWebhookBaseUrl,
} from "./OpenBotWebhookRelay.ts";

const PUBLIC_URL = "https://relay.buding.test:18443";
const TUNNEL_DOMAIN = "t.buding.test";

interface CapturedUpstreamRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

const PNG_PIXEL = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde,
]);

function makeTestHarness(options?: {
  readonly oidcTokens?: Readonly<Record<string, string>>;
  readonly allocations?: ReadonlyArray<ManagedEndpointAllocations.ManagedEndpointAllocation>;
  readonly tunnels?: ReadonlyArray<FrpTunnelRow>;
  readonly upstreamResponses?: ReadonlyArray<Response>;
}) {
  const oidcTokens = options?.oidcTokens ?? {
    "oidc-alice": "user-alice",
    "oidc-bob": "user-bob",
    "oidc-charlie": "user-charlie",
  };
  const otpMessages: Array<OpenBotOtpMessage> = [];
  const capturedUpstream: Array<CapturedUpstreamRequest> = [];
  const responseQueue = [...(options?.upstreamResponses ?? [])];

  const httpClient = HttpClient.make((request: HttpClientRequest.HttpClientRequest) => {
    const bodyBytes = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array(0);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers[key.toLowerCase()] = value;
    }
    capturedUpstream.push({
      method: request.method,
      url: request.url,
      headers,
      body: bodyBytes,
    });
    const next = responseQueue.shift() ?? new Response("ok", { status: 200 });
    return Effect.succeed(HttpClientResponse.fromWeb(request, next));
  });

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

  const allocationsList = options?.allocations ?? [];
  const tunnelRows = options?.tunnels ?? [];
  const endpointResolver = OpenBotEnvironmentEndpointResolver.of({
    resolveHttpBaseUrl: ({ userId, environmentId }) => {
      const allocation =
        allocationsList.find(
          (entry) => entry.userId === userId && entry.environmentId === environmentId,
        ) ?? null;
      const tunnel =
        allocation?.tunnelId !== null && allocation?.tunnelId !== undefined
          ? (tunnelRows.find((row) => row.id === allocation.tunnelId) ?? null)
          : null;
      return Effect.succeed(
        resolveManagedWebhookBaseUrl({
          allocation,
          tunnel,
          config: { publicUrl: PUBLIC_URL, tunnelDomain: TUNNEL_DOMAIN },
        }),
      );
    },
  });

  const deps = Layer.mergeAll(
    OpenBotStore.layerMemory,
    Digest.layerWebCrypto,
    SecureRandom.layerWebCrypto,
    Layer.succeed(RelayIdentityVerifier.RelayIdentityVerifier, verifier),
    Layer.succeed(OpenBotEnvironmentEndpointResolver, endpointResolver),
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(OpenBotOtpDelivery, {
      deliver: (message) => Effect.sync(() => void otpMessages.push(message)),
    }),
  );

  const layer = OpenBotRoutes.layerRoutesWithServices({
    publicUrl: PUBLIC_URL,
    tunnelDomain: TUNNEL_DOMAIN,
  }).pipe(Layer.provide(deps));

  const { handler, dispose } = HttpRouter.toWebHandler(layer, { disableLogger: true });

  const call = (path: string, init?: RequestInit) =>
    Effect.promise(() => handler(new Request(`${PUBLIC_URL}${path}`, init)));

  const json = (path: string, init?: RequestInit) =>
    call(path, init).pipe(
      Effect.flatMap((response) =>
        Effect.promise(async () => ({
          status: response.status,
          headers: response.headers,
          body: (await response.json()) as Record<string, unknown>,
        })),
      ),
    );

  return {
    call,
    json,
    otpMessages,
    capturedUpstream,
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

describe("OpenBot relay-node platform", () => {
  it.effect("supports unified OIDC SSO exchange, access tokens, email OTP, and logout", () =>
    Effect.gen(function* () {
      const app = makeTestHarness();
      try {
        // Direct OIDC bearer works on /v1/openbot/me.
        const meOidc = yield* app.json("/v1/openbot/me", { headers: bearer("oidc-alice") });
        expect(meOidc.status).toBe(200);
        expect(meOidc.body.userSub).toBe("user-alice");
        expect(meOidc.body.edition).toBe("personal");

        // OIDC -> self-hosted session exchange works without a second login.
        const exchanged = yield* app.json(
          "/v1/auth/oidc/exchange",
          jsonInit("POST", { email: "alice@acme.test" }, "oidc-alice"),
        );
        expect(exchanged.status).toBe(200);
        const sessionToken = exchanged.body.sessionToken as string;
        expect(sessionToken.length).toBeGreaterThan(20);

        const meSession = yield* app.json("/v1/openbot/me", { headers: bearer(sessionToken) });
        expect(meSession.status).toBe(200);
        expect(meSession.body.userSub).toBe("user-alice");
        expect(meSession.body.email).toBe("alice@acme.test");

        // Short-lived access token matches AccountAccessTokens shape ({ accessToken, expiresAt: number }).
        const access = yield* app.json("/v1/auth/access-token", {
          method: "POST",
          headers: bearer(sessionToken),
        });
        expect(access.status).toBe(200);
        expect(typeof access.body.accessToken).toBe("string");
        expect(typeof access.body.expiresAt).toBe("number");

        const meAccess = yield* app.json("/v1/openbot/me", {
          headers: bearer(access.body.accessToken as string),
        });
        expect(meAccess.status).toBe(200);
        expect(meAccess.body.userSub).toBe("user-alice");

        // Logout revokes the session token.
        const loggedOut = yield* app.json("/v1/auth/logout", {
          method: "POST",
          headers: bearer(sessionToken),
        });
        expect(loggedOut.status).toBe(200);
        const afterLogout = yield* app.json("/v1/openbot/me", { headers: bearer(sessionToken) });
        expect(afterLogout.status).toBe(401);

        // Self-hosted email OTP flow.
        const start = yield* app.json(
          "/v1/auth/email/start",
          jsonInit("POST", { email: "dana@buding.test" }),
        );
        expect(start.status).toBe(200);
        expect(typeof start.body.challengeId).toBe("string");
        expect(typeof start.body.expiresAt).toBe("number");
        expect(app.otpMessages.length).toBe(1);
        const otp = app.otpMessages[0]!;

        const wrongCode = yield* app.json(
          "/v1/auth/email/verify",
          jsonInit("POST", { challengeId: otp.challengeId, code: "000000" }),
        );
        expect(wrongCode.status).toBe(401);

        const verified = yield* app.json(
          "/v1/auth/email/verify",
          jsonInit("POST", { challengeId: otp.challengeId, code: otp.code }),
        );
        expect(verified.status).toBe(200);
        expect(typeof verified.body.sessionToken).toBe("string");
        expect((verified.body.user as { email: string }).email).toBe("dana@buding.test");
      } finally {
        yield* app.dispose();
      }
    }),
  );

  it.effect("enforces organization CRUD, seat limits, and owner/admin RBAC", () =>
    Effect.gen(function* () {
      const app = makeTestHarness();
      try {
        const created = yield* app.json(
          "/v1/openbot/orgs",
          jsonInit(
            "POST",
            {
              name: "Acme Robotics",
              slug: "acme-robotics",
              edition: "team",
              seatLimit: 2,
              quotas: { maxBots: 25 },
            },
            "oidc-alice",
          ),
        );
        expect(created.status).toBe(201);
        const orgId = created.body.id as string;
        expect(created.body.role).toBe("owner");
        expect(created.body.seatLimit).toBe(2);

        // Add 2nd member (fills seat limit = 2).
        const addBob = yield* app.json(
          `/v1/openbot/orgs/${orgId}/members`,
          jsonInit(
            "POST",
            { userSub: "user-bob", email: "bob@acme.test", role: "admin" },
            "oidc-alice",
          ),
        );
        expect(addBob.status).toBe(201);

        // 3rd member exceeds seat limit -> 409.
        const addCharlie = yield* app.json(
          `/v1/openbot/orgs/${orgId}/members`,
          jsonInit("POST", { userSub: "user-charlie", role: "member" }, "oidc-alice"),
        );
        expect(addCharlie.status).toBe(409);
        expect(addCharlie.body.error).toBe("seat_limit_exceeded");

        // Admin cannot promote self to owner or remove owner.
        const adminPromote = yield* app.json(
          `/v1/openbot/orgs/${orgId}/members`,
          jsonInit("POST", { userSub: "user-bob", role: "owner" }, "oidc-bob"),
        );
        expect(adminPromote.status).toBe(403);

        const adminRemoveOwner = yield* app.json(`/v1/openbot/orgs/${orgId}/members/user-alice`, {
          method: "DELETE",
          headers: bearer("oidc-bob"),
        });
        expect(adminRemoveOwner.status).toBe(403);

        // Owner cannot remove the last owner.
        const removeLastOwner = yield* app.json(`/v1/openbot/orgs/${orgId}/members/user-alice`, {
          method: "DELETE",
          headers: bearer("oidc-alice"),
        });
        expect(removeLastOwner.status).toBe(409);
        expect(removeLastOwner.body.error).toBe("cannot_remove_last_owner");

        // Owner upgrades org edition & seatLimit, then removes Bob and adds Charlie.
        const updated = yield* app.json(
          `/v1/openbot/orgs/${orgId}`,
          jsonInit(
            "PATCH",
            { edition: "enterprise", seatLimit: 3, settings: { ssoOnly: true } },
            "oidc-alice",
          ),
        );
        expect(updated.status).toBe(200);
        expect(updated.body.edition).toBe("enterprise");
        expect(updated.body.seatLimit).toBe(3);

        const addCharlieNow = yield* app.json(
          `/v1/openbot/orgs/${orgId}/members`,
          jsonInit("POST", { userSub: "user-charlie", role: "member" }, "oidc-alice"),
        );
        expect(addCharlieNow.status).toBe(201);

        // Regular member cannot PATCH org.
        const memberPatch = yield* app.json(
          `/v1/openbot/orgs/${orgId}`,
          jsonInit("PATCH", { name: "Hijacked" }, "oidc-charlie"),
        );
        expect(memberPatch.status).toBe(403);

        // Removing Bob succeeds.
        const removeBob = yield* app.json(`/v1/openbot/orgs/${orgId}/members/user-bob`, {
          method: "DELETE",
          headers: bearer("oidc-alice"),
        });
        expect(removeBob.status).toBe(200);

        const orgs = yield* app.json("/v1/openbot/orgs", { headers: bearer("oidc-alice") });
        expect(orgs.status).toBe(200);
        expect((orgs.body.organizations as Array<{ edition: string }>)[0]?.edition).toBe(
          "enterprise",
        );
      } finally {
        yield* app.dispose();
      }
    }),
  );

  it.effect(
    "publishes marketplace agents, templates, skills, and plugins with strict org isolation",
    () =>
      Effect.gen(function* () {
        const app = makeTestHarness();
        try {
          // Alice creates Org A; Bob creates Org B.
          const orgA = (yield* app.json(
            "/v1/openbot/orgs",
            jsonInit("POST", { name: "Org A", slug: "org-a", edition: "enterprise" }, "oidc-alice"),
          )).body.id as string;
          const orgB = (yield* app.json(
            "/v1/openbot/orgs",
            jsonInit("POST", { name: "Org B", slug: "org-b", edition: "enterprise" }, "oidc-bob"),
          )).body.id as string;

          // 1. Agents: multipart publish (public + Org A private).
          const publicAgentForm = new FormData();
          publicAgentForm.set("category", "coding");
          publicAgentForm.set(
            "snapshot",
            encodeJson({
              botId: "bot-public-1",
              name: "Public Coder",
              title: "Code Reviewer",
              description: "Reviews pull requests cleanly.",
              avatarSeed: "public-coder",
              avatarHue: 215,
              skills: [],
              routines: [],
            }),
          );
          publicAgentForm.set("avatar", new Blob([PNG_PIXEL], { type: "image/png" }), "avatar.png");

          const publicAgent = yield* app.json("/v1/marketplace/agents/", {
            method: "POST",
            headers: bearer("oidc-alice"),
            body: publicAgentForm,
          });
          expect(publicAgent.status).toBe(201);
          const publicAgentId = publicAgent.body.agentId as string;
          expect(publicAgent.body.status).toBe("approved");

          const privateAgent = yield* app.json(
            "/v1/marketplace/agents",
            jsonInit(
              "POST",
              {
                orgId: orgA,
                category: "automation",
                snapshot: {
                  botId: "bot-secret-a",
                  name: "OrgA Internal Bot",
                  title: "Internal Ops",
                  description: "Private to Org A",
                  avatarSeed: "orga-bot",
                  avatarHue: 150,
                  skills: [],
                  routines: [],
                },
              },
              "oidc-alice",
            ),
          );
          expect(privateAgent.status).toBe(201);
          const privateAgentId = privateAgent.body.agentId as string;

          // Alice scoped to Org A sees both public + Org A private.
          const aliceList = yield* app.json(`/v1/marketplace/agents/?orgId=${orgA}`, {
            headers: bearer("oidc-alice"),
          });
          expect(aliceList.status).toBe(200);
          const aliceAgentIds = (aliceList.body.agents as Array<{ id: string }>).map((a) => a.id);
          expect(aliceAgentIds).toContain(publicAgentId);
          expect(aliceAgentIds).toContain(privateAgentId);

          // Bob scoped to Org B sees ONLY public agent, never Org A's private agent.
          const bobList = yield* app.json("/v1/marketplace/agents", {
            headers: bearer("oidc-bob", { "x-openbot-org-id": orgB }),
          });
          expect(bobList.status).toBe(200);
          const bobAgentIds = (bobList.body.agents as Array<{ id: string }>).map((a) => a.id);
          expect(bobAgentIds).toContain(publicAgentId);
          expect(bobAgentIds).not.toContain(privateAgentId);

          // Bob cannot pass Org A's orgId (403) or directly fetch Org A's agent (404).
          const bobSpoofOrg = yield* app.json(`/v1/marketplace/agents?orgId=${orgA}`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobSpoofOrg.status).toBe(403);

          const bobDirectPrivate = yield* app.json(`/v1/marketplace/agents/${privateAgentId}`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobDirectPrivate.status).toBe(404);

          // Listing lookup by source agentId + install + avatar download.
          const listing = yield* app.json("/v1/marketplace/agents/bot-public-1/listing", {
            headers: bearer("oidc-bob"),
          });
          expect(listing.status).toBe(200);
          expect(listing.body.id).toBe(publicAgentId);

          const installed = yield* app.json(
            `/v1/marketplace/agents/${publicAgentId}/install`,
            jsonInit("POST", { receiptId: "receipt-1" }, "oidc-bob"),
          );
          expect(installed.status).toBe(200);
          expect(installed.body.installed).toBe(true);

          const avatarRes = yield* app.call(`/v1/openbot/assets/agent/${publicAgentId}`);
          expect(avatarRes.status).toBe(200);
          expect(avatarRes.headers.get("content-type")).toBe("image/png");

          // 2. Agent Templates: 22-char Base64Url ID contract + org isolation.
          const tplRes = yield* app.json(
            "/v1/agent-templates/",
            jsonInit(
              "POST",
              {
                orgId: orgA,
                sourceAgentId: "local-agent-1",
                snapshot: {
                  name: "OrgA Template",
                  title: "Analyst",
                  description: "Internal workflow template",
                  avatarSeed: "orga-tpl",
                  avatarHue: 30,
                  skills: [],
                  routines: [],
                },
              },
              "oidc-alice",
            ),
          );
          expect(tplRes.status).toBe(201);
          const tplId = tplRes.body.id as string;
          expect(tplId).toMatch(/^[A-Za-z0-9_-]{22}$/u);

          const bobReadTpl = yield* app.json(`/v1/agent-templates/${tplId}`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobReadTpl.status).toBe(404);

          const aliceReadTpl = yield* app.json(`/v1/agent-templates/${tplId}`, {
            headers: bearer("oidc-alice"),
          });
          expect(aliceReadTpl.status).toBe(200);
          expect(aliceReadTpl.body.name).toBe("OrgA Template");

          // 3. Skills: real ZIP bundle upload, SHA-256 verification, version download & org isolation.
          const skillMarkdown =
            '---\nname: "Deploy Helper"\ndescription: "Runs safe production deployments."\n---\n\nAlways run health checks.\n';
          const zipChunks = yield* Stream.make(
            Zip.file("SKILL.md", skillMarkdown, { method: "Store" }),
          ).pipe(Stream.pipeThroughChannel(Zip.encode()), Stream.runCollect);
          let totalZip = 0;
          for (const chunk of zipChunks) totalZip += chunk.byteLength;
          const zipBytes = new Uint8Array(totalZip);
          let zipOffset = 0;
          for (const chunk of zipChunks) {
            zipBytes.set(chunk, zipOffset);
            zipOffset += chunk.byteLength;
          }

          const skillForm = new FormData();
          skillForm.set("category", "automation");
          skillForm.set("orgId", orgA);
          skillForm.set(
            "bundle",
            new Blob([zipBytes], { type: "application/zip" }),
            "deploy-helper.zip",
          );

          const skillSub = yield* app.json("/v1/skills/", {
            method: "POST",
            headers: bearer("oidc-alice"),
            body: skillForm,
          });
          expect(skillSub.status).toBe(201);
          const skillId = skillSub.body.skillId as string;
          const versionId = skillSub.body.id as string;
          expect(skillSub.body.slug).toBe("deploy-helper");

          const aliceSkillDetail = yield* app.json(`/v1/skills/${skillId}`, {
            headers: bearer("oidc-alice", { "x-openbot-org-id": orgA }),
          });
          expect(aliceSkillDetail.status).toBe(200);
          expect(aliceSkillDetail.body.instructions).toBe("Always run health checks.");
          expect(aliceSkillDetail.body.files).toEqual(["SKILL.md"]);

          const aliceVersionContent = yield* app.call(
            `/v1/skills/${skillId}/versions/${versionId}/content`,
            { headers: bearer("oidc-alice", { "x-openbot-org-id": orgA }) },
          );
          expect(aliceVersionContent.status).toBe(200);
          const downloadedBytes = new Uint8Array(
            yield* Effect.promise(() => aliceVersionContent.arrayBuffer()),
          );
          expect(downloadedBytes).toEqual(zipBytes);

          // Bob cannot access Org A's private skill detail or content.
          const bobSkillDetail = yield* app.json(`/v1/skills/${skillId}`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobSkillDetail.status).toBe(404);
          const bobSkillContent = yield* app.call(`/v1/skills/${skillId}/content`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobSkillContent.status).toBe(404);

          // 4. Plugins catalog + install + org isolation.
          const pluginPub = yield* app.json(
            "/v1/plugins",
            jsonInit(
              "POST",
              {
                orgId: orgA,
                name: "Jira Sync",
                description: "Syncs issues with Jira",
                category: "productivity",
                version: "1.2.0",
                manifest: { permissions: ["issues:read"] },
              },
              "oidc-alice",
            ),
          );
          expect(pluginPub.status).toBe(201);
          const pluginId = pluginPub.body.id as string;

          const bobPlugin = yield* app.json(`/v1/plugins/${pluginId}`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobPlugin.status).toBe(404);

          const aliceInstallPlugin = yield* app.json(
            `/v1/plugins/${pluginId}/install`,
            jsonInit("POST", {}, "oidc-alice", { "x-openbot-org-id": orgA }),
          );
          expect(aliceInstallPlugin.status).toBe(200);
          expect(aliceInstallPlugin.body.installs).toBe(1);
        } finally {
          yield* app.dispose();
        }
      }),
  );

  it.effect(
    "publishes and serves hosted sites with sandbox CSP and strict path traversal rejection",
    () =>
      Effect.gen(function* () {
        const app = makeTestHarness();
        try {
          // Reject unsafe paths on publish.
          const unsafePublish = yield* app.json(
            "/v1/openbot/sites",
            jsonInit(
              "POST",
              {
                slug: "bad-site",
                title: "Bad",
                files: {
                  "../escape.html": {
                    contentBase64: Base64.encode(new TextEncoder().encode("nope")),
                    contentType: "text/html",
                  },
                },
              },
              "oidc-alice",
            ),
          );
          expect(unsafePublish.status).toBe(400);

          // Publish valid public site.
          const published = yield* app.json(
            "/v1/openbot/sites",
            jsonInit(
              "POST",
              {
                slug: "demo-landing",
                title: "Demo Landing",
                visibility: "public",
                files: {
                  "index.html": {
                    contentBase64: Base64.encode(new TextEncoder().encode("<h1>Hello Buding</h1>")),
                    contentType: "text/html; charset=utf-8",
                  },
                  "assets/app.js": {
                    contentBase64: Base64.encode(new TextEncoder().encode("console.log('ok');")),
                    contentType: "application/javascript; charset=utf-8",
                  },
                },
              },
              "oidc-alice",
            ),
          );
          expect(published.status).toBe(201);
          expect(published.body.url).toBe(`${PUBLIC_URL}/sites/demo-landing/`);

          // Serve default index.html with CSP sandbox header.
          const indexRes = yield* app.call("/sites/demo-landing");
          expect(indexRes.status).toBe(200);
          expect(indexRes.headers.get("content-type")).toContain("text/html");
          expect(indexRes.headers.get("content-security-policy")).toContain("sandbox");
          expect(indexRes.headers.get("x-content-type-options")).toBe("nosniff");
          expect(yield* Effect.promise(() => indexRes.text())).toBe("<h1>Hello Buding</h1>");

          // Serve nested asset.
          const jsRes = yield* app.call("/sites/demo-landing/assets/app.js");
          expect(jsRes.status).toBe(200);
          expect(jsRes.headers.get("content-type")).toContain("application/javascript");
          expect(yield* Effect.promise(() => jsRes.text())).toBe("console.log('ok');");

          // Strict path normalization rejects traversal, backslashes, and absolute paths.
          expect(normalizeSiteAssetPath("")).toBe("index.html");
          expect(normalizeSiteAssetPath("assets/app.js")).toBe("assets/app.js");
          expect(normalizeSiteAssetPath("../secret.txt")).toBeNull();
          expect(normalizeSiteAssetPath("assets/../../etc/passwd")).toBeNull();
          expect(normalizeSiteAssetPath("%2e%2e/secret.txt")).toBeNull();
          expect(normalizeSiteAssetPath("/etc/passwd")).toBeNull();
          expect(normalizeSiteAssetPath("assets\\app.js")).toBeNull();

          // HTTP path traversal attempts are strictly rejected (never 200).
          const slashEncodedTraversal = yield* app.call(
            "/sites/demo-landing/assets/..%2findex.html",
          );
          expect(slashEncodedTraversal.status).toBe(400);

          const backslashTraversal = yield* app.call("/sites/demo-landing/..%5cindex.html");
          expect(backslashTraversal.status).toBe(400);

          const normalizedEscape = yield* app.call("/sites/demo-landing/%2e%2e/secret.txt");
          expect([400, 404]).toContain(normalizedEscape.status);

          // Org-scoped hosted site enforces membership.
          const orgA = (yield* app.json(
            "/v1/openbot/orgs",
            jsonInit("POST", { name: "Site Org", slug: "site-org", edition: "team" }, "oidc-alice"),
          )).body.id as string;
          const orgSite = yield* app.json(
            "/v1/openbot/sites",
            jsonInit(
              "POST",
              {
                slug: "internal-docs",
                title: "Internal Docs",
                orgId: orgA,
                visibility: "org",
                files: {
                  "index.html": {
                    contentBase64: Base64.encode(new TextEncoder().encode("<h1>Secret Docs</h1>")),
                    contentType: "text/html",
                  },
                },
              },
              "oidc-alice",
            ),
          );
          expect(orgSite.status).toBe(201);
          expect((yield* app.call("/sites/internal-docs")).status).toBe(401);
          expect(
            (yield* app.call("/sites/internal-docs", { headers: bearer("oidc-bob") })).status,
          ).toBe(403);
          const memberOrgSite = yield* app.call("/sites/internal-docs", {
            headers: bearer("oidc-alice"),
          });
          expect(memberOrgSite.status).toBe(200);
          expect(yield* Effect.promise(() => memberOrgSite.text())).toBe("<h1>Secret Docs</h1>");

          // Delete site.
          const deleted = yield* app.json("/v1/openbot/sites/demo-landing", {
            method: "DELETE",
            headers: bearer("oidc-alice"),
          });
          expect(deleted.status).toBe(200);
          expect((yield* app.call("/sites/demo-landing")).status).toBe(404);
        } finally {
          yield* app.dispose();
        }
      }),
  );

  it.effect(
    "relays public webhooks preserving custom port, raw body bytes, and signature headers",
    () =>
      Effect.gen(function* () {
        const allocation: ManagedEndpointAllocations.ManagedEndpointAllocation = {
          userId: "user-alice",
          environmentId: "env-prod-1",
          hostname: `t3-prod-aaaa.${TUNNEL_DOMAIN}`,
          tunnelId: "tunnel-1",
          tunnelName: "t3coderelay-managedendpoint-prod-aaaa",
          dnsRecordId: `wildcard:t3-prod-aaaa.${TUNNEL_DOMAIN}`,
          readyAt: "2026-12-16T00:00:00.000Z",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
          updatedAt: "2026-12-16T00:00:00.000Z",
          generation: 1,
          tunnelReleasedAt: null,
          connectorToken: null,
        };
        const liveTunnel: FrpTunnelRow = {
          id: "tunnel-1",
          name: allocation.tunnelName,
          secret: "secret",
          ingress: [{ hostname: allocation.hostname, service: "http://127.0.0.1:3773" }],
          createdAt: "2026-12-16T00:00:00.000Z",
          deletedAt: null,
          connectedAt: "2026-12-16T00:00:00.000Z",
          connsInactiveAt: null,
        };
        const app = makeTestHarness({
          allocations: [allocation],
          tunnels: [liveTunnel],
          upstreamResponses: [
            new Response('{"received":true}', {
              status: 202,
              headers: { "content-type": "application/json" },
            }),
            new Response("challenge-echo-42", {
              status: 200,
              headers: { "content-type": "text/plain" },
            }),
          ],
        });
        try {
          const reg = yield* app.json(
            "/v1/openbot/webhooks/routes",
            jsonInit(
              "POST",
              {
                environmentId: "env-prod-1",
                provider: "slack",
                targetPath: "/api/openbot/hooks/slack",
              },
              "oidc-alice",
            ),
          );
          expect(reg.status).toBe(201);
          const routeToken = reg.body.routeToken as string;
          expect(reg.body.webhookUrl).toBe(`${PUBLIC_URL}/hooks/openbot/${routeToken}`);

          // Raw JSON with intentional irregular whitespace to prove byte-exact HMAC preservation.
          const rawPayload = '{  "event":  "message.channels", "text": "hello"  }';
          const postRes = yield* app.call(`/hooks/openbot/${routeToken}?team=T123`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-slack-signature": "v0=deadbeef",
              "x-slack-request-timestamp": "1734372000",
              "x-hub-signature-256": "sha256=cafebabe",
              "svix-id": "msg_123",
              "svix-signature": "v1,abc",
              "x-openbot-channel": "ch-1",
              authorization: "Bearer should-not-forward",
              cookie: "session=should-not-forward",
            },
            body: rawPayload,
          });
          expect(postRes.status).toBe(202);
          expect(yield* Effect.promise(() => postRes.text())).toBe('{"received":true}');

          expect(app.capturedUpstream.length).toBe(1);
          const forwarded = app.capturedUpstream[0]!;
          expect(forwarded.method).toBe("POST");
          expect(forwarded.url).toBe(
            `https://t3-prod-aaaa.${TUNNEL_DOMAIN}:18443/api/openbot/hooks/slack?team=T123`,
          );
          expect(new TextDecoder().decode(forwarded.body)).toBe(rawPayload);
          expect(forwarded.headers["x-slack-signature"]).toBe("v0=deadbeef");
          expect(forwarded.headers["x-slack-request-timestamp"]).toBe("1734372000");
          expect(forwarded.headers["x-hub-signature-256"]).toBe("sha256=cafebabe");
          expect(forwarded.headers["svix-id"]).toBe("msg_123");
          expect(forwarded.headers["svix-signature"]).toBe("v1,abc");
          expect(forwarded.headers["x-openbot-channel"]).toBe("ch-1");
          expect(forwarded.headers.authorization).toBeUndefined();
          expect(forwarded.headers.cookie).toBeUndefined();

          // GET verification challenge (e.g. WhatsApp / Slack).
          const challengeRes = yield* app.call(
            `/hooks/openbot/${routeToken}?hub.mode=subscribe&hub.challenge=challenge-echo-42`,
          );
          expect(challengeRes.status).toBe(200);
          expect(yield* Effect.promise(() => challengeRes.text())).toBe("challenge-echo-42");
          expect(app.capturedUpstream[1]?.url).toContain("hub.challenge=challenge-echo-42");

          // Route delivery metrics updated.
          const listed = yield* app.json("/v1/openbot/webhooks/routes", {
            headers: bearer("oidc-alice"),
          });
          const routes = listed.body.routes as Array<{
            routeToken: string;
            deliveryCount: number;
            lastStatus: number | null;
          }>;
          expect(routes[0]?.routeToken).toBe(routeToken);
          expect(routes[0]?.deliveryCount).toBe(2);
          expect(routes[0]?.lastStatus).toBe(200);

          // Delete route -> ingress returns 404.
          const deleted = yield* app.json(`/v1/openbot/webhooks/routes/${routeToken}`, {
            method: "DELETE",
            headers: bearer("oidc-alice"),
          });
          expect(deleted.status).toBe(200);
          expect((yield* app.call(`/hooks/openbot/${routeToken}`, { method: "POST" })).status).toBe(
            404,
          );
        } finally {
          yield* app.dispose();
        }
      }),
  );

  it.effect(
    "relays authenticated NEAR signature requests, enforces owner isolation, and forwards completions",
    () =>
      Effect.gen(function* () {
        const allocation: ManagedEndpointAllocations.ManagedEndpointAllocation = {
          userId: "user-alice",
          environmentId: "env-near-1",
          hostname: `t3-near-aaaa.${TUNNEL_DOMAIN}`,
          tunnelId: "tunnel-near-1",
          tunnelName: "t3coderelay-managedendpoint-near-aaaa",
          dnsRecordId: `wildcard:t3-near-aaaa.${TUNNEL_DOMAIN}`,
          readyAt: "2026-12-16T00:00:00.000Z",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
          updatedAt: "2026-12-16T00:00:00.000Z",
          generation: 1,
          tunnelReleasedAt: null,
          connectorToken: null,
        };
        const liveTunnel: FrpTunnelRow = {
          id: "tunnel-near-1",
          name: allocation.tunnelName,
          secret: "secret",
          ingress: [{ hostname: allocation.hostname, service: "http://127.0.0.1:3773" }],
          createdAt: "2026-12-16T00:00:00.000Z",
          deletedAt: null,
          connectedAt: "2026-12-16T00:00:00.000Z",
          connsInactiveAt: null,
        };
        const app = makeTestHarness({
          allocations: [allocation],
          tunnels: [liveTunnel],
          upstreamResponses: [
            new Response('{"accepted":true}', {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ],
        });
        try {
          // Unauthenticated request is rejected.
          const unauth = yield* app.json(
            "/v1/near/signatures",
            jsonInit("POST", { action: "approve-payment", summary: "Pay 1 NEAR" }),
          );
          expect(unauth.status).toBe(401);

          // Alice registers a relayed NEAR signature session bound to her managed environment.
          const created = yield* app.json(
            "/v1/near/signatures",
            jsonInit(
              "POST",
              {
                serverId: "env-near-1",
                action: "approve-payment",
                summary: "Transfer 1.25 NEAR to bob.testnet",
                signingUrl: "https://nearintents.openbot.run/near/sign#payload",
              },
              "oidc-alice",
            ),
          );
          expect(created.status).toBe(201);
          const nonce = created.body.nonce as string;
          expect(nonce.length).toBeGreaterThanOrEqual(8);
          expect(created.body.status).toBe("pending");

          // Bob cannot read or complete Alice's signature request.
          const bobRead = yield* app.json(`/v1/near/signatures/${nonce}`, {
            headers: bearer("oidc-bob"),
          });
          expect(bobRead.status).toBe(403);

          const bobComplete = yield* app.json(
            `/v1/near/signatures/${nonce}/complete`,
            jsonInit("POST", { data: "spoofed" }, "oidc-bob"),
          );
          expect(bobComplete.status).toBe(403);

          // Alice polls pending state.
          const pending = yield* app.json(`/v1/near/signatures/${nonce}`, {
            headers: bearer("oidc-alice"),
          });
          expect(pending.status).toBe(200);
          expect(pending.body.status).toBe("pending");
          expect(pending.body.summary).toBe("Transfer 1.25 NEAR to bob.testnet");

          // Alice completes the signature from mobile/remote client.
          const completed = yield* app.json(
            `/v1/near/signatures/${nonce}/complete`,
            jsonInit(
              "POST",
              {
                data: "eyJjcmVkZW50aWFsIjp7fX0",
                signature: "ed25519:abcd1234",
              },
              "oidc-alice",
            ),
          );
          expect(completed.status).toBe(200);
          expect(completed.body.accepted).toBe(true);
          expect(completed.body.status).toBe("completed");
          expect(completed.body.forwarded).toBe(true);
          expect(app.capturedUpstream.length).toBe(1);
          expect(app.capturedUpstream[0]?.url).toBe(
            `https://t3-near-aaaa.${TUNNEL_DOMAIN}:18443/v1/admin/near-wallet/v1/signature`,
          );

          // Duplicate completion is rejected with 409.
          const duplicate = yield* app.json(
            `/v1/near/signatures/${nonce}/complete`,
            jsonInit("POST", { data: "replay" }, "oidc-alice"),
          );
          expect(duplicate.status).toBe(409);

          // Alice reads back the completed signature.
          const fetched = yield* app.json(`/v1/near/signatures/${nonce}`, {
            headers: bearer("oidc-alice"),
          });
          expect(fetched.status).toBe(200);
          expect(fetched.body.status).toBe("completed");
          expect(fetched.body.data).toBe("eyJjcmVkZW50aWFsIjp7fX0");
          expect(fetched.body.signature).toBe("ed25519:abcd1234");
        } finally {
          yield* app.dispose();
        }
      }),
  );
});
