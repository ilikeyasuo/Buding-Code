import {
  AuthCollaboratorClientScopes,
  AuthCollaboratorTerminalScopes,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { describe, expect, it } from "vite-plus/test";

import {
  findFirstAllowedFallbackModel,
  isSharedRestrictedEnvironment,
  isSharedRestrictedSession,
} from "./sandboxClient.ts";

function makeSession(overrides: Partial<AuthSessionState>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
    ...overrides,
  };
}

describe("isSharedRestrictedEnvironment", () => {
  it("returns true for collaborator scopes that lack settings:write and providers:manage", () => {
    expect(isSharedRestrictedEnvironment(AuthCollaboratorClientScopes)).toBe(true);
    expect(
      isSharedRestrictedEnvironment([
        ...AuthCollaboratorClientScopes,
        ...AuthCollaboratorTerminalScopes,
      ]),
    ).toBe(true);
    expect(isSharedRestrictedEnvironment([AuthOrchestrationReadScope])).toBe(true);
    expect(isSharedRestrictedEnvironment([AuthOrchestrationOperateScope])).toBe(true);
  });

  it("returns false for full-access/owner scopes and unrelated or empty scopes", () => {
    expect(isSharedRestrictedEnvironment(AuthStandardClientScopes)).toBe(false);
    expect(
      isSharedRestrictedEnvironment([AuthOrchestrationReadScope, AuthSettingsWriteScope]),
    ).toBe(false);
    expect(
      isSharedRestrictedEnvironment([AuthOrchestrationOperateScope, AuthProvidersManageScope]),
    ).toBe(false);
    expect(isSharedRestrictedEnvironment([])).toBe(false);
    expect(isSharedRestrictedEnvironment(undefined)).toBe(false);
  });
});

describe("isSharedRestrictedSession", () => {
  it("checks authenticated session permissions first and falls back to scopes", () => {
    expect(
      isSharedRestrictedSession(
        makeSession({
          permissions: [...AuthCollaboratorClientScopes],
          scopes: [...AuthStandardClientScopes],
        }),
      ),
    ).toBe(true);
    expect(
      isSharedRestrictedSession(
        makeSession({
          permissions: [...AuthStandardClientScopes],
        }),
      ),
    ).toBe(false);
    expect(
      isSharedRestrictedSession(
        makeSession({
          authenticated: false,
          permissions: [...AuthCollaboratorClientScopes],
        }),
      ),
    ).toBe(false);
    expect(isSharedRestrictedSession(null)).toBe(false);
  });
});

describe("findFirstAllowedFallbackModel", () => {
  const providers = [
    {
      instanceId: "antigravity-main",
      driver: "antigravity",
      displayName: "Antigravity",
      enabled: true,
      models: [
        { slug: "gemini-2.5-pro", name: "Gemini 2.5 Pro", isCustom: false },
        { slug: "gemini-2.5-flash", name: "Gemini 2.5 Flash", isCustom: false },
      ],
    },
    {
      instanceId: "claude-main",
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      models: [{ slug: "claude-sonnet-4", name: "Claude Sonnet 4", isCustom: false }],
    },
  ];

  it("reports not missing when the selected model is still listed", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-main", model: "gemini-2.5-pro" },
        providers,
      }),
    ).toEqual({ isMissing: false });
  });

  it("picks the first remaining model on the same provider when a model was removed", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-main", model: "gemini-ultra-removed" },
        providers,
      }),
    ).toEqual({
      isMissing: true,
      fallback: {
        instanceId: "antigravity-main",
        model: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        providerLabel: "Antigravity",
      },
    });
  });

  it("falls back to another enabled provider when the original provider has no models", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-empty", model: "gemini-2.5-pro" },
        providers: [
          {
            instanceId: "antigravity-empty",
            driver: "antigravity",
            displayName: "Antigravity",
            enabled: true,
            models: [],
          },
          providers[1]!,
        ],
      }),
    ).toEqual({
      isMissing: true,
      fallback: {
        instanceId: "claude-main",
        model: "claude-sonnet-4",
        label: "Claude Sonnet 4",
        providerLabel: "Claude",
      },
    });
  });

  it("returns null fallback when no models remain available", () => {
    expect(
      findFirstAllowedFallbackModel({
        currentSelection: { instanceId: "antigravity-main", model: "gemini-2.5-pro" },
        providers: [
          {
            instanceId: "antigravity-main",
            driver: "antigravity",
            displayName: "Antigravity",
            enabled: true,
            models: [],
          },
        ],
      }),
    ).toEqual({
      isMissing: true,
      fallback: null,
    });
  });
});
