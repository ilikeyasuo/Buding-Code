import { describe, expect, it } from "vite-plus/test";

import {
  findOpenBotDeepLink,
  isImmediateOpenBotCallbackDeepLink,
  isOpenBotDeepLink,
  MCP_OAUTH_REDIRECT_URL,
  parseOpenBotDeepLink,
} from "./deepLinkRouter.ts";

describe("deepLinkRouter", () => {
  it("parses mcp-auth, slack-workspace, discord-guild, and near-signature openbot:// callbacks", () => {
    expect(MCP_OAUTH_REDIRECT_URL).toBe("openbot://mcp-auth");

    expect(parseOpenBotDeepLink("openbot://mcp-auth?state=st-1&code=cd-2")).toEqual({
      kind: "mcp-auth",
      state: "st-1",
      code: "cd-2",
    });
    expect(parseOpenBotDeepLink("openbot://mcp-auth?state=only-state")).toBeNull();

    expect(parseOpenBotDeepLink("openbot://slack-workspace?nonce=n1&grant=g1")).toEqual({
      kind: "slack-workspace",
      nonce: "n1",
      grant: "g1",
    });

    expect(parseOpenBotDeepLink("openbot://discord-guild?nonce=n2&grant=g2")).toEqual({
      kind: "discord-guild",
      nonce: "n2",
      grant: "g2",
    });

    expect(parseOpenBotDeepLink("openbot://near-signature?nonce=n3&data=sig-payload")).toEqual({
      kind: "near-signature",
      nonce: "n3",
      data: "sig-payload",
    });
  });

  it("parses invite, plugin, agent-template, and marketplace links", () => {
    expect(parseOpenBotDeepLink("openbot://invite/abc123")).toEqual({
      kind: "invite",
      url: "openbot://invite/abc123",
    });
    expect(parseOpenBotDeepLink("openbot://mcp-invite?token=xyz")).toEqual({
      kind: "invite",
      url: "openbot://mcp-invite?token=xyz",
    });
    expect(parseOpenBotDeepLink("https://openbot.run/invite/team-1")).toEqual({
      kind: "invite",
      url: "https://openbot.run/invite/team-1",
    });

    expect(parseOpenBotDeepLink("openbot://plugins/linear-sync")).toEqual({
      kind: "plugin",
      slug: "linear-sync",
      url: "https://openbot.run/plugins/linear-sync",
    });

    expect(parseOpenBotDeepLink("openbot://agents/template-1")?.kind).toBe("agent-template");
    expect(parseOpenBotDeepLink("openbot://marketplace/skills/research-bot")?.kind).toBe(
      "marketplace",
    );

    const emailLink = "openbot://email/srv-1/acc-1?message=msg-123%40example.com";
    expect(isOpenBotDeepLink(emailLink)).toBe(true);
    expect(parseOpenBotDeepLink(emailLink)).toEqual({
      kind: "email",
      url: emailLink,
    });
    expect(parseOpenBotDeepLink("openbot://email/srv-1?message=missing-account")).toBeNull();
    expect(parseOpenBotDeepLink("openbot://email/srv-1/acc-1")).toBeNull();
  });

  it("does not capture Clerk auth or unrelated T3 scheme links", () => {
    expect(isOpenBotDeepLink("t3code-dev://app/auth/callback?code=clerk-code")).toBe(false);
    expect(isOpenBotDeepLink("t3code://app/welcome")).toBe(false);
    expect(isOpenBotDeepLink("https://example.com/foo")).toBe(false);
    expect(
      findOpenBotDeepLink([
        "t3code://app/auth/callback?code=1",
        "openbot://mcp-auth?state=s&code=c",
      ]),
    ).toEqual({
      kind: "mcp-auth",
      state: "s",
      code: "c",
    });

    expect(isImmediateOpenBotCallbackDeepLink("openbot://mcp-auth?state=s&code=c")).toBe(true);
    expect(isImmediateOpenBotCallbackDeepLink("openbot://slack-workspace?nonce=n&grant=g")).toBe(
      true,
    );
    expect(isImmediateOpenBotCallbackDeepLink("openbot://discord-guild?nonce=n&grant=g")).toBe(
      true,
    );
    expect(isImmediateOpenBotCallbackDeepLink("openbot://near-signature?nonce=n&data=d")).toBe(
      true,
    );
    expect(isImmediateOpenBotCallbackDeepLink("openbot://invite/abc123")).toBe(false);
    expect(isImmediateOpenBotCallbackDeepLink("openbot://plugins/linear")).toBe(false);
  });
});
