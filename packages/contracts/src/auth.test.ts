import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  AuthClientSession,
  AuthCollaboratorClientScopes,
  AuthCollaboratorTerminalScopes,
  AuthEnvironmentScopes,
  AuthEnvironmentScope,
  authScopeRequiredResponse,
  AuthGrantScopes,
  AuthModelPolicy,
  AuthPairingLink,
  AuthStandardClientScopes,
  authScopeResponse,
  AuthSessionState,
  sessionGrantsScope,
} from "./auth.ts";
import { EnvironmentAuthInvalidError } from "./environmentHttp.ts";

const decodeAuthPairingLinkJson = Schema.decodeSync(Schema.toCodecJson(AuthPairingLink));
const decodeAuthClientSessionJson = Schema.decodeSync(Schema.toCodecJson(AuthClientSession));
const decodeAuthSessionStateJson = Schema.decodeSync(Schema.toCodecJson(AuthSessionState));

describe("authorization grants", () => {
  it("decodes legacy review credentials without offering them in new grants", () => {
    const decodeAuthEnvironmentScopes = Schema.decodeSync(AuthEnvironmentScopes);

    expect(decodeAuthEnvironmentScopes(["review:write"])).toEqual(["review:write"]);
    const decodeAuthGrantScopes = Schema.decodeUnknownSync(AuthGrantScopes);

    expect(() => decodeAuthGrantScopes(["review:write"])).toThrow();
    expect(AuthStandardClientScopes).not.toContain("review:write");
  });

  // Keep the pre-granular vocabulary frozen to expose compatibility regressions.
  const oldScopes = Schema.Array(
    Schema.Literals([
      "orchestration:read",
      "orchestration:operate",
      "terminal:operate",
      "review:write",
      "access:read",
      "access:write",
      "relay:read",
      "relay:write",
    ]),
  );

  const decodeOldScopes = Schema.decodeUnknownSync(oldScopes);

  it.each(AuthEnvironmentScope.literals)(
    "keeps %s permission errors decodable by old clients",
    (scope) => {
      const response = authScopeRequiredResponse(scope);
      expect(decodeOldScopes([response.requiredScope])).toEqual([response.requiredScope]);
      expect(response.requiredPermission).toBe(scope);
    },
  );

  it("keeps old clients able to decode grants with new permissions", () => {
    const response = authScopeResponse(AuthStandardClientScopes);
    expect(decodeOldScopes(response.scopes)).toEqual(response.scopes);
    expect(response.permissions).toEqual(AuthStandardClientScopes);
    expect(response.scopes).not.toContain("filesystem:read");
  });

  it("ignores unknown response permissions without falling back to broader scopes", () => {
    const decodeAuthSessionState = Schema.decodeUnknownSync(AuthSessionState);

    const session = decodeAuthSessionState({
      authenticated: true,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: ["orchestration:operate"],
      permissions: ["future:permission"],
    });
    expect(session.permissions).toEqual([]);
    expect(sessionGrantsScope(session, "orchestration:operate")).toBe(false);
    expect(sessionGrantsScope(session, "settings:write")).toBe(false);
  });

  it.each([
    {
      label: "exact permissions over the legacy presentation",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        permissions: ["filesystem:read"],
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "a permission absent from the legacy presentation",
      session: { authenticated: true, scopes: [], permissions: ["filesystem:read"] },
      scope: "filesystem:read",
      expected: true,
    },

    {
      label: "the parent on a server that predates the split",
      session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
      scope: "settings:write",
      expected: true,
    },
    {
      label: "only the exact scope on a server that knows the split",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        auth: { serverUpdateScope: "environment:maintain" },
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "the exact scope regardless of server version",
      session: { authenticated: true, scopes: ["settings:write"], auth: {} },
      scope: "settings:write",
      expected: true,
    },
    {
      label: "nothing for an unauthenticated session",
      session: { authenticated: false, scopes: ["orchestration:operate"], auth: {} },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "no parent for scopes that were never split",
      session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
      scope: "access:write",
      expected: false,
    },
  ] as const)("sessionGrantsScope accepts $label", ({ session, scope, expected }) => {
    expect(sessionGrantsScope(session, scope)).toBe(expected);
  });

  it("keeps auth invalid credential failure reasons forward- and backward-compatible", () => {
    const codec = Schema.toCodecJson(EnvironmentAuthInvalidError);
    const expired = new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
      traceId: "trace-1",
    });
    const encoded = Schema.encodeSync(codec)(expired);
    expect(encoded).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });
    expect(Schema.decodeSync(codec)(encoded).credentialFailureReason).toBe("session_expired");
    expect(
      Schema.decodeSync(codec)({
        _tag: "EnvironmentAuthInvalidError",
        code: "auth_invalid",
        reason: "invalid_credential",
        traceId: "trace-old",
      }).credentialFailureReason,
    ).toBeUndefined();
    expect(
      Schema.decodeSync(codec)({
        _tag: "EnvironmentAuthInvalidError",
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "future_reason",
        traceId: "trace-future",
      }).credentialFailureReason,
    ).toBeUndefined();
  });

  it("limits collaborator default scopes to workspace work without host administration", () => {
    for (const included of [
      "orchestration:read",
      "orchestration:operate",
      "filesystem:read",
      "filesystem:write",
      "source-control:write",
      "preview:operate",
    ]) {
      expect(AuthCollaboratorClientScopes).toContain(included);
    }

    for (const excluded of [
      "settings:write",
      "providers:manage",
      "access:read",
      "access:write",
      "environment:maintain",
      "relay:write",
      "relay:configure",
      "diagnostics:read",
      "terminal:read",
      "terminal:operate",
    ]) {
      expect(AuthCollaboratorClientScopes).not.toContain(excluded);
    }

    expect(AuthCollaboratorTerminalScopes).toEqual(["terminal:read", "terminal:operate"]);
  });

  it("decodes AuthModelPolicy and rejects empty model strings", () => {
    const decode = Schema.decodeUnknownExit(AuthModelPolicy);

    expect(
      Exit.isSuccess(
        decode({
          allowedModels: [{ providerKind: "antigravity", models: ["gemini-4-neon-medium"] }],
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decode({
          allowedModels: [{ providerKind: "antigravity", models: [""] }],
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decode({
          allowedModels: [{ providerKind: "antigravity", models: ["   "] }],
        }),
      ),
    ).toBe(true);
  });

  it("accepts optional collaborator policy fields on pairing and session DTOs", () => {
    const policy = {
      allowedModels: [{ providerKind: "antigravity", models: ["gemini-4-neon-medium"] }],
    };

    const pairingLink = decodeAuthPairingLinkJson({
      id: "link-1",
      scopes: ["orchestration:read"],
      subject: "collaborator",
      createdAt: "2026-12-25T09:00:00.000Z",
      expiresAt: "2026-12-26T09:00:00.000Z",
      modelPolicy: policy,
      maxSessionExpiresAt: "2026-12-26T09:00:00.000Z",
    });
    expect(pairingLink.modelPolicy?.allowedModels[0]?.models).toEqual(["gemini-4-neon-medium"]);

    const session = decodeAuthClientSessionJson({
      sessionId: "sess-1",
      subject: "collaborator",
      scopes: ["orchestration:read"],
      method: "dpop-access-token",
      client: { deviceType: "desktop" },
      issuedAt: "2026-12-25T09:00:00.000Z",
      expiresAt: "2026-12-25T13:00:00.000Z",
      lastConnectedAt: null,
      connected: true,
      current: false,
      modelPolicy: policy,
      maxSessionExpiresAt: "2026-12-26T09:00:00.000Z",
      pairingLinkId: "link-1",
    });
    expect(session.pairingLinkId).toBe("link-1");

    const sessionState = decodeAuthSessionStateJson({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["dpop-access-token"],
        sessionCookieName: "session",
      },
      modelPolicy: policy,
      maxSessionExpiresAt: "2026-12-26T09:00:00.000Z",
      pairingLinkId: "link-1",
    });
    expect(sessionState.pairingLinkId).toBe("link-1");
  });
});
