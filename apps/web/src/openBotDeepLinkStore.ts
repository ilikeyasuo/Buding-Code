import { openBotMarketLink, openBotPluginLink } from "@t3tools/shared/openbotLinks";
import { create } from "zustand";

export type OpenBotDeepLinkPayload =
  | {
      readonly kind: "near-signature";
      readonly nonce: string;
      readonly data: string;
      readonly url: string;
    }
  | {
      readonly kind: "mcp-auth";
      readonly state: string;
      readonly code: string;
      readonly url: string;
    }
  | {
      readonly kind: "slack-workspace";
      readonly nonce: string;
      readonly grant: string;
      readonly url: string;
    }
  | {
      readonly kind: "discord-guild";
      readonly nonce: string;
      readonly grant: string;
      readonly url: string;
    }
  | { readonly kind: "plugin"; readonly slug: string; readonly url: string }
  | { readonly kind: "mcp-invite"; readonly token: string; readonly url: string }
  | { readonly kind: "team-invite"; readonly token: string; readonly url: string }
  | { readonly kind: "email"; readonly url: string }
  | { readonly kind: "agent-template"; readonly url: string }
  | { readonly kind: "marketplace"; readonly url: string };

export type OpenBotDeepLinkKind = OpenBotDeepLinkPayload["kind"];

export type PendingOpenBotDeepLink<K extends OpenBotDeepLinkKind = OpenBotDeepLinkKind> = Extract<
  OpenBotDeepLinkPayload,
  { readonly kind: K }
> & {
  readonly seq: number;
};

type PendingByKind = {
  readonly [K in OpenBotDeepLinkKind]?: PendingOpenBotDeepLink<K>;
};

interface OpenBotDeepLinkStoreState {
  readonly nextSeq: number;
  readonly pending: PendingByKind;
}

const useOpenBotDeepLinkStore = create<OpenBotDeepLinkStoreState>(() => ({
  nextSeq: 1,
  pending: {},
}));

export function enqueueOpenBotDeepLink(payload: OpenBotDeepLinkPayload): PendingOpenBotDeepLink {
  let created: PendingOpenBotDeepLink | null = null;
  useOpenBotDeepLinkStore.setState((state) => {
    const entry = { ...payload, seq: state.nextSeq } as PendingOpenBotDeepLink;
    created = entry;
    return {
      nextSeq: state.nextSeq + 1,
      pending: {
        ...state.pending,
        [payload.kind]: entry,
      },
    };
  });
  return created!;
}

export function peekOpenBotDeepLink<K extends OpenBotDeepLinkKind>(
  kind: K,
): PendingOpenBotDeepLink<K> | null {
  return (useOpenBotDeepLinkStore.getState().pending[kind] as PendingOpenBotDeepLink<K>) ?? null;
}

function consumeOpenBotDeepLink<K extends OpenBotDeepLinkKind>(
  kind: K,
  expectedSeq?: number,
): PendingOpenBotDeepLink<K> | null {
  const current = peekOpenBotDeepLink(kind);
  if (!current) return null;
  if (expectedSeq !== undefined && current.seq !== expectedSeq) return null;
  useOpenBotDeepLinkStore.setState((state) => {
    const nextPending = { ...state.pending };
    delete nextPending[kind];
    return { ...state, pending: nextPending };
  });
  return current;
}

/**
 * Subscribe to pending and future deep links of `kind`.
 * When `consume` is true (default), each entry is removed from the queue when delivered.
 * Initial delivery runs in a microtask so React effects never trigger synchronous cascading renders.
 */
export function subscribeOpenBotDeepLink<K extends OpenBotDeepLinkKind>(
  kind: K,
  listener: (entry: PendingOpenBotDeepLink<K>) => void,
  options?: { readonly consume?: boolean },
): () => void {
  const shouldConsume = options?.consume !== false;
  let active = true;
  let lastDeliveredSeq = 0;

  const deliver = () => {
    if (!active) return;
    const current = peekOpenBotDeepLink(kind);
    if (!current || current.seq <= lastDeliveredSeq) return;
    lastDeliveredSeq = current.seq;
    const payload = shouldConsume ? consumeOpenBotDeepLink(kind, current.seq) : current;
    if (payload) {
      listener(payload);
    }
  };

  queueMicrotask(deliver);
  const unsubscribe = useOpenBotDeepLinkStore.subscribe(deliver);
  return () => {
    active = false;
    unsubscribe();
  };
}

const TEAM_INVITE_HOSTS = new Set(["invite", "join"]);

function extractInviteToken(url: URL): string {
  const queryToken =
    url.searchParams.get("token")?.trim() ||
    url.searchParams.get("invite")?.trim() ||
    url.searchParams.get("code")?.trim();
  if (queryToken) return queryToken;
  const path = url.pathname.replace(/^\/+/u, "").replace(/\/+$/u, "");
  if (path.toLowerCase().startsWith("invite/")) {
    return decodeURIComponent(path.slice("invite/".length));
  }
  return path ? decodeURIComponent(path) : url.href;
}

export function parseOpenBotWebDeepLink(rawUrl: string): OpenBotDeepLinkPayload | null {
  const value = rawUrl.trim();
  if (value.length === 0 || value.length > 4096) return null;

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

  const parsed = URL.parse(value);
  if (!parsed) return null;

  if (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === "openbot.run" &&
    /^\/invite\/[^/]+/iu.test(parsed.pathname)
  ) {
    return { kind: "team-invite", token: extractInviteToken(parsed), url: value };
  }

  if (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.searchParams.get("email") &&
    parsed.searchParams.get("emailAccount") &&
    parsed.searchParams.get("emailMessage")
  ) {
    const serverId = parsed.searchParams.get("email")?.trim() ?? "";
    const accountId = parsed.searchParams.get("emailAccount")?.trim() ?? "";
    const message = parsed.searchParams.get("emailMessage")?.trim() ?? "";
    if (!serverId || !accountId || !message) return null;
    const resolvedUrl =
      parsed.pathname === "/app"
        ? value
        : `openbot://email/${encodeURIComponent(serverId)}/${encodeURIComponent(accountId)}?${new URLSearchParams({ message }).toString()}`;
    return { kind: "email", url: resolvedUrl };
  }

  if (parsed.protocol !== "openbot:") return null;
  const host = parsed.hostname.toLowerCase();

  if (host === "email") {
    const message = parsed.searchParams.get("message")?.trim() ?? "";
    const parts = parsed.pathname.replace(/^\/+/u, "").split("/").filter(Boolean);
    return parts.length === 2 && message ? { kind: "email", url: value } : null;
  }

  if (host === "mcp-auth") {
    const code = parsed.searchParams.get("code")?.trim() ?? "";
    const state = parsed.searchParams.get("state")?.trim() ?? "";
    return code && state ? { kind: "mcp-auth", state, code, url: value } : null;
  }

  if (host === "slack-workspace") {
    const nonce = parsed.searchParams.get("nonce")?.trim() ?? "";
    const grant = parsed.searchParams.get("grant")?.trim() ?? "";
    return nonce && grant ? { kind: "slack-workspace", nonce, grant, url: value } : null;
  }

  if (host === "discord-guild") {
    const nonce = parsed.searchParams.get("nonce")?.trim() ?? "";
    const grant = parsed.searchParams.get("grant")?.trim() ?? "";
    return nonce && grant ? { kind: "discord-guild", nonce, grant, url: value } : null;
  }

  if (host === "near-signature") {
    const nonce = parsed.searchParams.get("nonce")?.trim() ?? "";
    const data = parsed.searchParams.get("data")?.trim() ?? "";
    return nonce && data ? { kind: "near-signature", nonce, data, url: value } : null;
  }

  if (host === "mcp-invite") {
    const token = extractInviteToken(parsed);
    return token ? { kind: "mcp-invite", token, url: value } : null;
  }

  if (TEAM_INVITE_HOSTS.has(host)) {
    const token = extractInviteToken(parsed);
    return token ? { kind: "team-invite", token, url: value } : null;
  }

  const path = parsed.pathname.replace(/^\/+/u, "");
  if ((host === "agents" || host === "agent" || host === "templates") && path.length > 0) {
    return { kind: "agent-template", url: value };
  }
  if ((host === "marketplace" || host === "market" || host === "skills") && path.length > 0) {
    return { kind: "marketplace", url: value };
  }

  return null;
}
