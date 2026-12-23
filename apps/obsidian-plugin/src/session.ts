import { isDynamicRecord, isString } from "./rpc-client.ts";

const MAX_TOKEN_LENGTH = 4096;

export interface SavedServer {
  readonly id: string;
  readonly name: string;
  readonly serverUrl: string;
  readonly authToken: string;
}

export interface Session {
  readonly servers: readonly SavedServer[];
  readonly activeServerId: string;
}

export interface ParsedServerCredentials {
  readonly serverUrl: string;
  readonly token: string;
  readonly label?: string;
}

export function normalizeServerUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z\d+-]*:\/\//u.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  parsed.search = "";
  parsed.hash = "";
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
}

export function parseServerCredentialsInput(
  rawUrl: string,
  rawToken: string,
): ParsedServerCredentials | null {
  const trimmedUrl = rawUrl.trim();
  const trimmedToken = rawToken.trim();
  if (!trimmedUrl) return null;

  const candidate = /^[a-zA-Z][a-zA-Z\d+-]*:\/\//u.test(trimmedUrl)
    ? trimmedUrl
    : `https://${trimmedUrl}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const hashParams = new URLSearchParams(
    parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash,
  );
  const urlToken =
    hashParams.get("token")?.trim() || parsed.searchParams.get("token")?.trim() || "";
  const hostedHost = parsed.searchParams.get("host")?.trim() || "";
  const hostedLabel = parsed.searchParams.get("label")?.trim() || "";

  const resolvedUrl = hostedHost ? normalizeServerUrl(hostedHost) : normalizeServerUrl(trimmedUrl);
  if (!resolvedUrl) return null;

  return {
    serverUrl: resolvedUrl,
    token: trimmedToken || urlToken,
    ...(hostedLabel ? { label: hostedLabel } : {}),
  };
}

function readServer(value: unknown): SavedServer | null {
  if (!isDynamicRecord(value)) return null;
  if (!isString(value.id) || !value.id.trim()) return null;
  if (!isString(value.serverUrl)) return null;
  const serverUrl = normalizeServerUrl(value.serverUrl);
  if (!serverUrl) return null;
  if (!isString(value.authToken)) return null;
  const authToken = value.authToken.trim();
  if (!authToken || authToken.length > MAX_TOKEN_LENGTH || /\s/u.test(authToken)) return null;
  const fallbackName = new URL(serverUrl).host;
  const name = isString(value.name) && value.name.trim() ? value.name.trim() : fallbackName;
  return { id: value.id.trim(), name, serverUrl, authToken };
}

export function readSession(value: unknown): Session | null {
  if (!isDynamicRecord(value) || !Array.isArray(value.servers)) return null;
  const servers = value.servers.flatMap((entry) => {
    const server = readServer(entry);
    return server ? [server] : [];
  });
  if (servers.length === 0) return null;
  const requestedActive = isString(value.activeServerId) ? value.activeServerId.trim() : "";
  const active = servers.find((server) => server.id === requestedActive) ?? servers[0]!;
  return { servers, activeServerId: active.id };
}

export function activeServer(session: Session): SavedServer {
  return (
    session.servers.find((server) => server.id === session.activeServerId) ?? session.servers[0]!
  );
}

export function upsertServer(session: Session | null, server: SavedServer): Session {
  const existing = session?.servers ?? [];
  const match = existing.find((entry) => entry.serverUrl === server.serverUrl);
  const nextServer: SavedServer = match ? { ...server, id: match.id } : server;
  const servers = match
    ? existing.map((entry) => (entry.id === match.id ? nextServer : entry))
    : [...existing, nextServer];
  return { servers, activeServerId: nextServer.id };
}

export function setActiveServer(session: Session, serverId: string): Session {
  if (!session.servers.some((entry) => entry.id === serverId)) return session;
  return { ...session, activeServerId: serverId };
}

export function removeServer(session: Session, serverId: string): Session | null {
  const remaining = session.servers.filter((entry) => entry.id !== serverId);
  if (remaining.length === 0) return null;
  const nextActive = remaining.some((entry) => entry.id === session.activeServerId)
    ? session.activeServerId
    : remaining[0]!.id;
  return { servers: remaining, activeServerId: nextActive };
}
