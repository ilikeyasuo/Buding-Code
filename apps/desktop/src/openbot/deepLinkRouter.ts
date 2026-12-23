import { openBotMarketLink, openBotPluginLink } from "@t3tools/shared/openbotLinks";

export const OPENBOT_PROTOCOL = "openbot";
export const MCP_OAUTH_REDIRECT_URL = "openbot://mcp-auth";
export const SLACK_OAUTH_REDIRECT_URL = "openbot://slack-workspace";
export const DISCORD_OAUTH_REDIRECT_URL = "openbot://discord-guild";

export type OpenBotDesktopDeepLink =
  | { readonly kind: "invite"; readonly url: string }
  | { readonly kind: "email"; readonly url: string }
  | { readonly kind: "plugin"; readonly slug: string; readonly url: string }
  | { readonly kind: "agent-template"; readonly url: string }
  | { readonly kind: "marketplace"; readonly url: string }
  | { readonly kind: "mcp-auth"; readonly state: string; readonly code: string }
  | { readonly kind: "slack-workspace"; readonly nonce: string; readonly grant: string }
  | { readonly kind: "discord-guild"; readonly nonce: string; readonly grant: string }
  | { readonly kind: "near-signature"; readonly nonce: string; readonly data: string };

export function messagingCallbackRedeemEndpoint(
  link: Extract<OpenBotDesktopDeepLink, { kind: "slack-workspace" | "discord-guild" }>,
): {
  readonly path: string;
  readonly body: { readonly nonce: string; readonly grant: string };
} {
  return {
    path:
      link.kind === "slack-workspace"
        ? "/api/openbot/messaging/slack/oauth/complete"
        : "/api/openbot/messaging/discord/oauth/complete",
    body: { nonce: link.nonce, grant: link.grant },
  };
}

const MCP_OAUTH_HOST = "mcp-auth";
const SLACK_WORKSPACE_HOST = "slack-workspace";
const DISCORD_GUILD_HOST = "discord-guild";
const NEAR_SIGNATURE_HOST = "near-signature";
const INVITE_HOSTS = new Set(["invite", "join", "mcp-invite"]);

function parseProtocolUrl(value: string): URL | null {
  if (value.length === 0 || value.length > 4096) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function parseInviteDeepLink(value: string): OpenBotDesktopDeepLink | null {
  const url = parseProtocolUrl(value);
  if (!url) return null;
  if (url.protocol === `${OPENBOT_PROTOCOL}:` && INVITE_HOSTS.has(url.hostname.toLowerCase())) {
    const hasPathToken = url.pathname.replace(/^\/+/u, "").length > 0;
    const hasQueryToken =
      url.searchParams.has("token") ||
      url.searchParams.has("invite") ||
      url.searchParams.has("code");
    if (hasPathToken || hasQueryToken) {
      return { kind: "invite", url: value };
    }
    return null;
  }
  if (
    url.protocol === "https:" &&
    url.hostname.toLowerCase() === "openbot.run" &&
    /^\/invite\/[^/]+/iu.test(url.pathname)
  ) {
    return { kind: "invite", url: value };
  }
  return null;
}

function parseCallbackDeepLink(value: string): OpenBotDesktopDeepLink | null {
  const url = parseProtocolUrl(value);
  if (!url || url.protocol !== `${OPENBOT_PROTOCOL}:`) return null;
  const host = url.hostname.toLowerCase();

  if (host === MCP_OAUTH_HOST) {
    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();
    return code && state ? { kind: "mcp-auth", state, code } : null;
  }

  if (host === SLACK_WORKSPACE_HOST) {
    const nonce = url.searchParams.get("nonce")?.trim();
    const grant = url.searchParams.get("grant")?.trim();
    return nonce && grant ? { kind: "slack-workspace", nonce, grant } : null;
  }

  if (host === DISCORD_GUILD_HOST) {
    const nonce = url.searchParams.get("nonce")?.trim();
    const grant = url.searchParams.get("grant")?.trim();
    return nonce && grant ? { kind: "discord-guild", nonce, grant } : null;
  }

  if (host === NEAR_SIGNATURE_HOST) {
    const nonce = url.searchParams.get("nonce")?.trim();
    const data = url.searchParams.get("data")?.trim();
    return nonce && data ? { kind: "near-signature", nonce, data } : null;
  }

  return null;
}

/**
 * Parses OpenBot deep links (`openbot://...` and `https://openbot.run/...`) without interfering
 * with T3 Code's own `t3code://` Clerk authentication or pairing schemes.
 */
export function parseOpenBotDeepLink(value: string): OpenBotDesktopDeepLink | null {
  const callback = parseCallbackDeepLink(value);
  if (callback) return callback;

  const invite = parseInviteDeepLink(value);
  if (invite) return invite;

  const plugin = openBotPluginLink(value);
  if (plugin) {
    return { kind: "plugin", slug: plugin.slug, url: plugin.link };
  }

  const market = openBotMarketLink(value);
  if (market) {
    return market._tag === "template"
      ? { kind: "agent-template", url: market.link }
      : { kind: "marketplace", url: market.link };
  }

  const parsed = parseProtocolUrl(value);
  if (parsed && parsed.protocol === `${OPENBOT_PROTOCOL}:`) {
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.replace(/^\/+/u, "");
    if (host === "email") {
      const message = parsed.searchParams.get("message")?.trim() ?? "";
      const parts = path.split("/").filter(Boolean);
      if (parts.length === 2 && message.length > 0) {
        return { kind: "email", url: value };
      }
    }
    if ((host === "agents" || host === "agent" || host === "templates") && path.length > 0) {
      return { kind: "agent-template", url: value };
    }
    if ((host === "marketplace" || host === "market" || host === "skills") && path.length > 0) {
      return { kind: "marketplace", url: value };
    }
  }

  return null;
}

export function isImmediateOpenBotCallbackDeepLink(value: string | undefined): value is string {
  if (typeof value !== "string") return false;
  const parsed = parseOpenBotDeepLink(value);
  return (
    parsed !== null &&
    (parsed.kind === "mcp-auth" ||
      parsed.kind === "slack-workspace" ||
      parsed.kind === "discord-guild" ||
      parsed.kind === "near-signature")
  );
}

export function isOpenBotDeepLink(value: string | undefined): value is string {
  return typeof value === "string" && parseOpenBotDeepLink(value) !== null;
}

export function findOpenBotDeepLink(values: readonly string[]): OpenBotDesktopDeepLink | null {
  for (const value of values) {
    const parsed = parseOpenBotDeepLink(value);
    if (parsed) return parsed;
  }
  return null;
}
