import { OidcTokenError, type OidcTokenResponse } from "@t3tools/shared/oidcClient";
import { describe, expect, it } from "vite-plus/test";

import { createOidcAccountSession } from "./oidcAccountSession.ts";

const idToken = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

const token = (access: string, overrides: Partial<OidcTokenResponse> = {}): OidcTokenResponse => ({
  access_token: access,
  refresh_token: `refresh-${access}`,
  expires_in: 3600,
  id_token: idToken({ sub: "user-1", email: "a@example.test" }),
  ...overrides,
});

function setup(refresh: (refreshToken: string) => Promise<OidcTokenResponse>) {
  let stored: string | null = null;
  let clock = 0;
  const session = createOidcAccountSession({
    storage: {
      get: () => stored,
      set: (value) => {
        stored = value;
      },
      remove: () => {
        stored = null;
      },
    },
    signIn: async () => token("first"),
    refresh,
    now: () => clock,
  });
  const accounts: Array<string | null> = [];
  session.accountSource.addListener((resources) => accounts.push(resources.user?.id ?? null));
  return {
    session,
    accounts,
    advance: (ms: number) => {
      clock += ms;
    },
    stored: () => stored,
  };
}

describe("createOidcAccountSession", () => {
  it("refreshes once near expiry and keeps the rotated token", async () => {
    const calls: Array<string> = [];
    const { session, advance, accounts } = setup(async (refreshToken) => {
      calls.push(refreshToken);
      return token("second", { id_token: undefined });
    });
    expect(accounts).toEqual([null]);
    await session.signIn();
    expect(accounts).toEqual([null, "user-1"]);
    expect(await session.getAccessToken()).toBe("first");

    advance(3_600_000);
    const [a, b] = await Promise.all([session.getAccessToken(), session.getAccessToken()]);
    expect([a, b]).toEqual(["second", "second"]);
    expect(calls).toEqual(["refresh-first"]);
    expect(session.getAccount()?.email).toBe("a@example.test");
    expect(accounts).toEqual([null, "user-1"]);
  });

  it("signs out when the provider rejects the refresh token, but not on other failures", async () => {
    let failure: Error = new Error("offline");
    const { session, advance, accounts, stored } = setup(async () => {
      throw failure;
    });
    await session.signIn();
    advance(3_600_000);

    await expect(session.getAccessToken()).rejects.toThrow("offline");
    expect(session.getAccount()?.id).toBe("user-1");

    failure = new OidcTokenError({ status: 400, error: "invalid_grant", description: null });
    expect(await session.getAccessToken()).toBeNull();
    expect(session.getAccount()).toBeNull();
    expect(stored()).toBeNull();
    expect(accounts).toEqual([null, "user-1", null]);
  });
});
