import { openBotMarketLink, openBotMarketPath } from "@t3tools/shared/openbotLinks";
import type { NavigationState, PartialState } from "@react-navigation/native";

const OPENBOT_SECTIONS = new Set([
  "search",
  "followUps",
  "tasks",
  "dashboard",
  "workflows",
  "schedule",
  "library",
  "crm",
  "remoteDesktop",
  "computerUse",
  "browserProfiles",
  "vault",
  "email",
  "extensions",
  "integrations",
  "marketplace",
  "notifications",
  "policies",
  "archivedThreads",
  "transfer",
  "wrapped",
]);

function splitPathAndQuery(raw: string): {
  readonly segments: readonly string[];
  readonly query: URLSearchParams;
} {
  const withoutHash = raw.split("#")[0] ?? "";
  const queryStart = withoutHash.indexOf("?");
  const pathname = (queryStart === -1 ? withoutHash : withoutHash.slice(0, queryStart)).replace(
    /^\/+|\/+$/g,
    "",
  );
  const query = new URLSearchParams(queryStart === -1 ? "" : withoutHash.slice(queryStart + 1));
  return {
    segments: pathname === "" ? [] : pathname.split("/"),
    query,
  };
}

function resolveOpenBotDeepLinkPath(rawPath: string): string | null {
  const { segments, query } = splitPathAndQuery(rawPath);
  const head = segments[0];
  if (!head) return null;

  if (head === "channels" && segments.length === 3 && segments[1] && segments[2]) {
    return `settings/bots/channel/${segments[1]}/${segments[2]}`;
  }
  if (
    (head === "bots" || head === "agents") &&
    segments.length === 3 &&
    segments[1] &&
    segments[2]
  ) {
    return `settings/bots/bot/${segments[1]}/${segments[2]}`;
  }
  if (head === "sections") {
    const focusTaskId = query.get("focusTaskId")?.trim();
    const suffix = focusTaskId ? `?focusTaskId=${encodeURIComponent(focusTaskId)}` : "";
    if (segments.length === 3 && segments[1] && segments[2] && OPENBOT_SECTIONS.has(segments[2])) {
      return `settings/bots/section/${segments[1]}/${segments[2]}${suffix}`;
    }
    if (segments.length === 2 && segments[1] && OPENBOT_SECTIONS.has(segments[1])) {
      const envId = query.get("environmentId")?.trim() || "default";
      return `settings/bots/section/${encodeURIComponent(envId)}/${segments[1]}${suffix}`;
    }
  }
  if (head === "settings" && segments[1] === "bots" && segments[2] === "section") {
    if (segments.length === 4 && segments[3] && OPENBOT_SECTIONS.has(segments[3])) {
      const envId = query.get("environmentId")?.trim() || "default";
      const focusTaskId = query.get("focusTaskId")?.trim();
      const suffix = focusTaskId ? `?focusTaskId=${encodeURIComponent(focusTaskId)}` : "";
      return `settings/bots/section/${encodeURIComponent(envId)}/${segments[3]}${suffix}`;
    }
  }
  if (head === "connect") {
    const pairingUrl =
      query.get("pairingUrl")?.trim() ||
      query.get("url")?.trim() ||
      `openbot://${rawPath.replace(/^\/+/, "")}`;
    return `connections/new?pairingUrl=${encodeURIComponent(pairingUrl)}`;
  }
  if (head === "join") {
    const pairingUrl = query.get("pairingUrl")?.trim() || query.get("url")?.trim();
    if (pairingUrl) {
      return `connections/new?pairingUrl=${encodeURIComponent(pairingUrl)}`;
    }
    return `settings/bots?openbot=${encodeURIComponent(`openbot://${rawPath.replace(/^\/+/, "")}`)}`;
  }
  if (head === "invite") {
    const pairingUrl = query.get("pairingUrl")?.trim() || query.get("url")?.trim();
    if (pairingUrl) {
      return `connections/new?pairingUrl=${encodeURIComponent(pairingUrl)}`;
    }
    const token = segments[1]?.trim() || query.get("token")?.trim() || "";
    if (!token) return null;
    return `settings/bots?openbot=${encodeURIComponent(`openbot://${rawPath.replace(/^\/+/, "")}`)}`;
  }
  if (head === "near-signature") {
    const nonce = query.get("nonce")?.trim() ?? "";
    const data = query.get("data")?.trim() ?? "";
    if (!nonce || !data) return null;
    const envId = query.get("environmentId")?.trim() || "default";
    return `settings/bots/section/${encodeURIComponent(envId)}/extensions?openbot=${encodeURIComponent(`openbot://${rawPath.replace(/^\/+/, "")}`)}`;
  }
  if (head === "plugins" && segments.length >= 2) {
    const envId = query.get("environmentId")?.trim() || "default";
    const pluginPath = segments.slice(1).join("/");
    const shareUrl = `https://openbot.run/plugins/${pluginPath}`;
    return `settings/bots/section/${encodeURIComponent(envId)}/extensions?openbot=${encodeURIComponent(shareUrl)}`;
  }
  if (head === "templates" && segments.length >= 2) {
    const envId = query.get("environmentId")?.trim() || "default";
    const templatePath = segments.slice(1).join("/");
    const agentUrl = `https://openbot.run/agents/${templatePath}`;
    const marketUrl = `https://openbot.run/marketplace/agents/${templatePath}`;
    const shareUrl = openBotMarketLink(agentUrl)
      ? agentUrl
      : openBotMarketLink(marketUrl)
        ? marketUrl
        : agentUrl;
    return `settings/bots/section/${encodeURIComponent(envId)}/marketplace?openbot=${encodeURIComponent(shareUrl)}`;
  }
  return null;
}

/**
 * The Expo dev client launches the app via
 * <scheme>://expo-development-client/?url=<packager> — that URL addresses
 * the launcher, not app navigation. Without this filter it falls through
 * to the NotFound wildcard route on every dev launch.
 */
export function shouldHandleAppLink(url: string, cloudConfigured: boolean): boolean {
  // Only the route: a thread link's ?prompt= may mention either lifecycle URL.
  if (url.startsWith("openbot:")) {
    if (openBotMarketLink(url) != null) return true;
    const stripped = url.replace(/^openbot:\/*/i, "");
    return resolveOpenBotDeepLinkPath(stripped) !== null;
  }
  const route = url.split(/[?#]/)[0] ?? "";
  return (
    !route.includes("://expo-development-client") &&
    !route.includes("://expo-sharing") &&
    // The OIDC sign-in's redirect, which the auth session consumes on Android.
    !route.includes("://oauth/callback") &&
    !/^(?:budcode|t3code)(?:-dev|-preview)?:\/*$/.test(url) &&
    (cloudConfigured || !CLOUD_ONLY_LINK_PATH.test(route))
  );
}

export function openBotSettingsPath(path: string): string {
  const preview = openBotMarketPath(path);
  if (preview) return "settings/bots?openbot=" + encodeURIComponent(preview.link);
  const resolved = resolveOpenBotDeepLinkPath(path);
  return resolved ?? path;
}

/**
 * Reads the initial app URL and, on Android, clears the native launch intent once a
 * handled link is consumed so an in-process JS reload cannot reopen it.
 */
export async function consumeInitialAppURL(input: {
  readonly getInitialURL: () => Promise<string | null>;
  readonly clearInitialURL?: () => void;
  readonly consumeNativeLaunchIntent: () => Promise<boolean> | boolean;
  readonly cloudConfigured: boolean;
  readonly isAndroid: boolean;
}): Promise<string | null> {
  const url = await input.getInitialURL();
  if (!url) return null;
  if (input.isAndroid && shouldHandleAppLink(url, input.cloudConfigured)) {
    try {
      input.clearInitialURL?.();
    } catch (error) {
      console.warn("[app-linking] failed to clear initial URL", error);
    }
    try {
      await input.consumeNativeLaunchIntent();
    } catch (error) {
      console.warn("[app-linking] failed to consume native launch intent", error);
    }
  }
  return url;
}

/**
 * Screens that only exist with T3 Connect configured. A build without it has
 * no entry points to them, so a link must not open one empty. Anchored to the
 * app-relative path (after `exp://host/--/` in Expo Go) so a file route whose
 * path merely ends in one of these names still opens.
 */
const CLOUD_ONLY_LINK_PATH =
  /^[a-z][\w+.-]*:\/*(?:[^/]*\/--\/)?(?:connect-onboarding|settings\/(?:auth|waitlist))\/*$/i;

/** Converts the cached Android notification URL to an app-relative thread path. */
export function takeCachedAndroidNotificationPath(
  linking: { getLinkingURL(): string | null; clearInitialURL(): void },
  receivedURL?: string,
): string | undefined {
  const url = linking.getLinkingURL();
  if (!url || (receivedURL !== undefined && receivedURL !== url)) return undefined;
  const matched =
    /^(?:budcode|t3code)(?:-dev|-preview)?:\/\/(threads\/[^/?#]+\/[^/?#]+|settings\/bots\/(?:channel|bot)\/[^/?#]+\/[^/?#]+|settings\/bots\/section\/[^/?#]+\/[^/?#]+)(\?[^#]+)?$/.exec(
      url,
    );
  const path = matched?.[1];
  const search = matched?.[2] ?? "";
  if (!path) return undefined;
  linking.clearInitialURL();
  try {
    decodeURI(path);
    return `/${path}${search}`;
  } catch {
    return undefined;
  }
}

/**
 * A file path param spanning every remaining segment. React Navigation 7 has no `:param*`
 * wildcard; it reads that as a one-segment param named `path*`.
 */
export const FILE_PATH_LINK_PARAM = ":path(.+)";

/** Keep the published draft URLs while using the root thread screen. */
export function restoreDraftLinkState(
  state: PartialState<NavigationState> | undefined,
  path: string,
) {
  const pathname = path.split("?")[0]?.replace(/^\/+|\/+$/g, "");
  if (!state || !pathname || !/^new\/draft(?:\/|$)/.test(pathname)) return state;
  const target = state.routes.at(-1);
  if (!target) return state;
  // The draft screen checks out its branch on mount; the checkout comes from the draft, not the link.
  const {
    branch: _branch,
    worktreePath: _worktreePath,
    ...draft
  } = (target.params ?? {}) as {
    readonly [param: string]: unknown;
  };
  const routes = state.routes.slice(0, -1);
  routes.push({ name: "Thread", params: { draft } });
  if (pathname !== "new/draft") routes.push(target);
  return { ...state, index: routes.length - 1, routes };
}

type LinkState = PartialState<NavigationState>;
type LinkRoute = LinkState["routes"][number];

function isLinkState(value: unknown): value is LinkState {
  return typeof value === "object" && value !== null && Array.isArray((value as LinkState).routes);
}

/** The first route named one of `names`, at any nesting depth of a parsed link. */
export function findLinkedRoute(
  state: LinkState | undefined,
  names: ReadonlyArray<string>,
): LinkRoute | undefined {
  for (const route of state?.routes ?? []) {
    if (names.includes(route.name)) return route;
    const nested = isLinkState(route.state) ? findLinkedRoute(route.state, names) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

/**
 * The last route named `name` (and accepted by `accept`, when given) at any depth of a live
 * navigation state, with the key of the navigator holding it, so an action can be dispatched as
 * that screen would. `focused` says whether it is that navigator's current route.
 */
export function findStackRoute(
  state: NavigationState | undefined,
  name: string,
  accept?: (params: Readonly<Record<string, unknown>> | undefined) => boolean,
):
  | { readonly navigatorKey: string; readonly routeKey: string; readonly focused: boolean }
  | undefined {
  if (!state) return undefined;
  for (let index = state.routes.length - 1; index >= 0; index -= 1) {
    const route = state.routes[index]!;
    if (
      route.name === name &&
      (accept === undefined ||
        accept(route.params as Readonly<Record<string, unknown>> | undefined))
    ) {
      return { navigatorKey: state.key, routeKey: route.key, focused: index === state.index };
    }
    const nested = route.state;
    // Mounted navigators always have keys; a partial state from a link has not been mounted yet.
    if (typeof nested?.key === "string") {
      const found = findStackRoute(nested as NavigationState, name, accept);
      if (found) return found;
    }
  }
  return undefined;
}

/** Rewrites the first route named one of `names`, keeping every untouched branch of the state. */
export function updateLinkedRoute(
  state: LinkState | undefined,
  names: ReadonlyArray<string>,
  update: (route: LinkRoute) => LinkRoute,
): LinkState | undefined {
  if (!state) return state;
  for (const [index, route] of state.routes.entries()) {
    let next: LinkRoute | undefined;
    if (names.includes(route.name)) next = update(route);
    else if (isLinkState(route.state)) {
      const nested = updateLinkedRoute(route.state, names, update);
      if (nested !== route.state) next = { ...route, state: nested };
    }
    if (next) {
      const routes = state.routes.slice();
      routes[index] = next;
      return { ...state, routes };
    }
  }
  return state;
}
