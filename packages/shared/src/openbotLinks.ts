import type { OpenBotMarketplaceInput } from "@t3tools/contracts/openbotMarketplace";
import {
  agentTemplateIdFromWebAppSearch,
  createAgentTemplateShareUrl,
  parseAgentTemplateUrl,
} from "@t3tools/openbot-vendor/agent-template-links";
import {
  createMarketplaceShareUrl,
  marketplaceListingFromWebAppSearch,
  parseMarketplaceUrl,
  type MarketplaceListingLink,
} from "@t3tools/openbot-vendor/marketplace-links";
import {
  createPluginShareUrl,
  parsePluginUrl,
  pluginSlugFromWebAppSearch,
} from "@t3tools/openbot-vendor/plugin-links";

export type OpenBotMarketLink = Extract<
  OpenBotMarketplaceInput,
  { _tag: "template" | "listingLink" }
>;

export type OpenBotPluginLink = {
  readonly _tag: "plugin";
  readonly slug: string;
  readonly link: string;
};

export type OpenBotDeepLink = OpenBotMarketLink | OpenBotPluginLink;

export { parsePluginUrl };

const template = (id: string): OpenBotMarketLink => ({
  _tag: "template",
  link: createAgentTemplateShareUrl(id),
});
const listing = (item: MarketplaceListingLink): OpenBotMarketLink => ({
  _tag: "listingLink",
  kind: item.kind,
  link: createMarketplaceShareUrl(item),
});
const plugin = (slug: string): OpenBotPluginLink => ({
  _tag: "plugin",
  slug,
  link: createPluginShareUrl(slug),
});

const normalizeOpenBotUrl = (input: unknown): string | null => {
  if (typeof input !== "string" || input.length > 2048) return null;
  return input.replace(/^(?:t3code(?:-dev|-preview)?|t3nitro(?:-dev)?):\/\//iu, "openbot://");
};

/** Native links and links copied from OpenBot resolve only to read-only previews. */
export function openBotMarketLink(input: unknown): OpenBotMarketLink | null {
  const url = normalizeOpenBotUrl(input);
  if (url === null) return null;
  try {
    if (/^(?:openbot:\/\/agents|https:\/\/openbot\.run\/agents)\//iu.test(url))
      return template(parseAgentTemplateUrl(url));
    if (/^(?:openbot:\/\/marketplace|https:\/\/openbot\.run\/marketplace)\//iu.test(url))
      return listing(parseMarketplaceUrl(url));
  } catch {
    // OpenBot throws for unsupported paths, identifiers and URL components.
    return null;
  }
  return null;
}

/** Resolves `openbot://plugins/<slug>` and `https://openbot.run/plugins/<slug>` links. */
export function openBotPluginLink(input: unknown): OpenBotPluginLink | null {
  const url = normalizeOpenBotUrl(input);
  if (url === null) return null;
  try {
    if (/^(?:openbot:\/\/plugins|https:\/\/openbot\.run\/plugins)\//iu.test(url))
      return plugin(parsePluginUrl(url));
  } catch {
    return null;
  }
  return null;
}

/** Resolves agent, skill, template, and plugin deep links across Web/Desktop/Mobile/Nitro. */
export function openBotDeepLink(input: unknown): OpenBotDeepLink | null {
  return openBotMarketLink(input) ?? openBotPluginLink(input);
}

/** App-local path after the client's URL prefix has been removed. */
export function openBotMarketPath(path: string): OpenBotMarketLink | null {
  const relative = path.startsWith("/") ? path.slice(1) : path;
  if (relative.startsWith("app?")) {
    const query = relative.slice(3).split("#", 1)[0]!;
    const id = agentTemplateIdFromWebAppSearch(query);
    if (id) return template(id);
    const item = marketplaceListingFromWebAppSearch(query);
    return item ? listing(item) : null;
  }
  return openBotMarketLink("openbot://" + relative);
}

/** App-local plugin path (`/app?plugin=<slug>` or `plugins/<slug>`). */
export function openBotPluginPath(path: string): OpenBotPluginLink | null {
  const relative = path.startsWith("/") ? path.slice(1) : path;
  if (relative.startsWith("app?")) {
    const query = relative.slice(3).split("#", 1)[0]!;
    const slug = pluginSlugFromWebAppSearch(query);
    return slug ? plugin(slug) : null;
  }
  return openBotPluginLink("openbot://" + relative);
}
