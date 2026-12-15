import type { OpenBotMarketplaceInput } from "@t3tools/contracts";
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

export type OpenBotMarketLink = Extract<
  OpenBotMarketplaceInput,
  { _tag: "template" | "listingLink" }
>;

const template = (id: string): OpenBotMarketLink => ({
  _tag: "template",
  link: createAgentTemplateShareUrl(id),
});
const listing = (item: MarketplaceListingLink): OpenBotMarketLink => ({
  _tag: "listingLink",
  kind: item.kind,
  link: createMarketplaceShareUrl(item),
});

/** Native links and links copied from OpenBot resolve only to read-only previews. */
export function openBotMarketLink(input: unknown): OpenBotMarketLink | null {
  if (typeof input != "string" || input.length > 2048) return null;
  const url = input.replace(/^(?:t3code(?:-dev|-preview)?|t3nitro(?:-dev)?):\/\//iu, "openbot://");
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
