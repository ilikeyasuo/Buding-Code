// oxlint-disable effecttsgo/global-fetch, effecttsgo/extends-native-error -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import { normalizeServerUrl } from "./storage.ts";

export type ConnectionBlock = "access" | "network";

export type HostProblem =
  | "access_denied"
  | "network_unreachable"
  | "auth_failed"
  | "auth_limited"
  | "unavailable"
  | "server_off";

export class HostConnectionError extends Error {
  readonly problem: HostProblem;
  readonly block: ConnectionBlock | null;
  readonly host: string;

  constructor(
    problem: HostProblem,
    message: string,
    options?: { readonly block?: ConnectionBlock | null; readonly host?: string },
  ) {
    super(message);
    this.problem = problem;
    this.block = options?.block ?? null;
    this.host = options?.host ?? "";
  }
}

export function hostProblem(error: unknown): HostProblem | null {
  return error instanceof HostConnectionError ? error.problem : null;
}

export function originMatchPattern(serverUrl: string): string | null {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return null;
  return `${new URL(normalized).origin}/*`;
}

export function hostFromUrl(serverUrl: string): string {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return serverUrl.trim();
  return new URL(normalized).host;
}

function hostPermissionsPayload(serverUrl: string): chrome.permissions.Permissions | null {
  const pattern = originMatchPattern(serverUrl);
  return pattern ? { origins: [pattern] } : null;
}

export async function hasHostPermission(serverUrl: string): Promise<boolean> {
  const perms = hostPermissionsPayload(serverUrl);
  if (!perms) return false;
  if (typeof chrome === "undefined" || typeof chrome.permissions?.contains !== "function") {
    return true;
  }
  return chrome.permissions.contains(perms).catch(() => true);
}

export async function requestHostPermission(serverUrl: string): Promise<boolean> {
  const perms = hostPermissionsPayload(serverUrl);
  if (!perms) return false;
  if (typeof chrome === "undefined" || typeof chrome.permissions?.request !== "function") {
    return true;
  }
  const already = await chrome.permissions.contains(perms).catch(() => false);
  if (already) return true;
  return chrome.permissions.request(perms).catch(() => false);
}

const REQUEST_TIMEOUT_MS = 12_000;

export async function classifyConnectionBlock(
  serverUrl: string,
  errorMessage: string,
): Promise<ConnectionBlock | null> {
  if (!normalizeServerUrl(serverUrl)) return null;
  const hasAccess = await hasHostPermission(serverUrl);
  if (!hasAccess) return "access";
  if (!errorMessage) return null;
  const lower = errorMessage.toLowerCase();
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network") ||
    lower.includes("err_") ||
    lower.includes("timeout") ||
    lower.includes("aborted") ||
    lower.includes("closed") ||
    lower.includes("econnrefused")
  ) {
    return "network";
  }
  return null;
}

export async function probeServerConnection(
  serverUrl: string,
  authToken: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: HostConnectionError }> {
  const normalized = normalizeServerUrl(serverUrl);
  const token = authToken.trim();
  if (!normalized) {
    return {
      ok: false,
      error: new HostConnectionError("unavailable", "Invalid server URL."),
    };
  }
  const host = hostFromUrl(normalized);
  if (!(await hasHostPermission(normalized))) {
    return {
      ok: false,
      error: new HostConnectionError("access_denied", `Access to ${host} is off.`, {
        block: "access",
        host,
      }),
    };
  }
  if (!token) {
    return {
      ok: false,
      error: new HostConnectionError("auth_failed", "Missing auth token.", { host }),
    };
  }
  try {
    const response = await fetchImpl(`${normalized}/api/auth/websocket-ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.ok) return { ok: true };
    if (response.status === 401 || response.status === 403) {
      if (token.startsWith("obcb_")) {
        return {
          ok: false,
          error: new HostConnectionError(
            "auth_limited",
            "Bridge-only token cannot open Side Panel chat.",
            { host },
          ),
        };
      }
      return {
        ok: false,
        error: new HostConnectionError("auth_failed", `HTTP ${response.status}`, { host }),
      };
    }
    return {
      ok: false,
      error: new HostConnectionError("server_off", `HTTP ${response.status}`, {
        block: "network",
        host,
      }),
    };
  } catch (error) {
    const hasAccess = await hasHostPermission(normalized);
    if (!hasAccess) {
      return {
        ok: false,
        error: new HostConnectionError("access_denied", `Access to ${host} is off.`, {
          block: "access",
          host,
        }),
      };
    }
    return {
      ok: false,
      error: new HostConnectionError(
        "network_unreachable",
        error instanceof Error && error.message ? error.message : `Cannot reach ${host}.`,
        { block: "network", host },
      ),
    };
  }
}
